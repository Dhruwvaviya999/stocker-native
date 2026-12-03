import {
  HttpStatus,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection, type ClientSession } from 'mongoose';

import { AppException, ErrorCode } from '@/common';

const TRANSACTION_UNAVAILABLE_MESSAGE =
  'This operation needs a transaction-capable database and the server is not configured for one. ' +
  'No stock was changed.';

/**
 * Transactions arrived in MongoDB 4.0 for replica sets and 4.2 for sharded
 * clusters. Anything older cannot run one whatever its topology.
 */
const MIN_TRANSACTION_MAJOR_VERSION = 4;

/** A mongos reports itself with this marker, and a sharded cluster can transact. */
const MONGOS_MARKER = 'isdbgrid';

/**
 * How many times a transaction may be retried after a write conflict.
 *
 * Conflicts are EXPECTED here, not exceptional: two people selling the same
 * variant at the same moment collide on one document by design. The retry is
 * what turns that collision into a correct serialised outcome — and because the
 * conditional update inside re-evaluates the stock guard on every attempt, a
 * retry can legitimately end in "insufficient stock" rather than success. That
 * is the right answer, not a failure of the retry.
 *
 * Bounded so a pathological hot document cannot hold a request open forever.
 */
const MAX_TRANSIENT_RETRIES = 5;

/** Mongo labels the errors that are safe to retry; these are the two that matter. */
const TRANSIENT_LABEL = 'TransientTransactionError';
const UNKNOWN_COMMIT_LABEL = 'UnknownTransactionCommitResult';

export interface TransactionCapability {
  supported: boolean;
  /** Replica set name, `mongos`, or `standalone`. For the startup log only. */
  topology: string;
  serverVersion: string;
}

/**
 * Work to run once the transaction has actually committed.
 *
 * Registered from INSIDE the transaction — where the interesting thing was
 * observed — and run afterwards, where it can no longer affect the outcome.
 * Phase 12 has exactly one caller: a stock movement that crosses a reorder
 * threshold registers the notification it wants raised.
 */
export type AfterCommitHook = () => Promise<void>;

export interface TransactionOptions {
  /**
   * Join a transaction the CALLER already opened, instead of starting one.
   *
   * Added in Phase 6, where receiving a purchase order has to update the order,
   * write a receipt AND move stock as one unit. The stock half is owned by
   * InventoryWriteService, so the two halves must share a session or the
   * guarantee is worthless.
   */
  session?: ClientSession;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function hasErrorLabel(error: unknown, label: string): boolean {
  if (!isRecord(error)) return false;
  const labels = error['errorLabels'];
  return Array.isArray(labels) && labels.includes(label);
}

/**
 * Runs multi-document work atomically, or refuses to run it at all.
 *
 * WHY THIS EXISTS. A stock transfer moves two inventory rows and writes two
 * ledger entries. Four writes that must all land or none of them: source
 * decremented but destination never credited is stock that has simply vanished,
 * and it would be invisible until somebody counted the shelf.
 *
 * MongoDB can only do that on a replica set or a sharded cluster. On a
 * standalone `mongod` there is no mechanism — so rather than performing the
 * writes one at a time and calling it atomic, this service DETECTS the
 * capability at startup and every stock mutation refuses to run without it.
 *
 * That is the deliberate strict reading of section 19. The alternative — a
 * compensating-write fallback that reverses the first write when the second
 * fails — sounds reasonable and is worse: the compensation can itself fail,
 * leaving exactly the silent partial state it was meant to prevent, and the
 * window is invisible to everything except a stock count. A refusal is
 * recoverable; a phantom quantity is not.
 *
 * See "Transaction requirements" in docs/inventory.md for the deployment setup.
 */
@Injectable()
export class TransactionService implements OnApplicationBootstrap {
  private readonly logger = new Logger(TransactionService.name);

  private capability: TransactionCapability = {
    supported: false,
    topology: 'unknown',
    serverVersion: 'unknown',
  };

  constructor(@InjectConnection() private readonly connection: Connection) {}

  /**
   * Probed once at startup rather than per request: the topology cannot change
   * under a live connection without the driver reconnecting, and a `hello` on
   * every stock movement would be a round trip bought for nothing.
   *
   * Read-only — it inspects the deployment rather than attempting a write, so a
   * boot never leaves a probe document behind.
   */
  async onApplicationBootstrap(): Promise<void> {
    this.capability = await this.probe();

    if (this.capability.supported) {
      this.logger.log(
        `Transactions available (${this.capability.topology}, MongoDB ${this.capability.serverVersion}). ` +
          'Stock mutations are atomic.',
      );
      return;
    }

    // Loud, because every stock mutation will refuse until it is fixed, and the
    // failure would otherwise look like an application bug to whoever hits it.
    this.logger.error(
      `Transactions UNAVAILABLE (${this.capability.topology}, MongoDB ${this.capability.serverVersion}). ` +
        'Every inventory mutation will be refused with TRANSACTION_UNAVAILABLE. ' +
        'Run MongoDB as a replica set — see apps/api/docs/inventory.md.',
    );
  }

  getCapability(): TransactionCapability {
    return this.capability;
  }

  isSupported(): boolean {
    return this.capability.supported;
  }

  /**
   * Overrides the detected capability. TEST ONLY.
   *
   * The refusal path has to be verifiable, and tearing down a replica set to
   * prove the server says no would be an absurd way to test it. Nothing in the
   * application calls this.
   */
  setCapabilityForTesting(capability: Partial<TransactionCapability>): void {
    this.capability = { ...this.capability, ...capability };
  }

  /**
   * Refuses the operation unless the deployment can make it atomic.
   *
   * 503, not 400: nothing is wrong with the request. The server cannot honour it
   * safely, and saying so is more useful than a generic failure.
   */
  assertAvailable(): void {
    if (!this.capability.supported) {
      throw new AppException(
        ErrorCode.TRANSACTION_UNAVAILABLE,
        TRANSACTION_UNAVAILABLE_MESSAGE,
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
  }

  /**
   * Runs `work` inside a transaction, retrying transient conflicts.
   *
   * THE CALLBACK MUST BE SAFE TO RUN MORE THAN ONCE. A write conflict discards
   * everything the attempt did and starts again, so the callback must derive its
   * decisions from reads taken INSIDE it — never from a value captured before
   * the transaction began. That is why the stock guard lives in the update's own
   * filter rather than in an `if` above it: on a retry the filter is re-applied
   * against the committed state, and the outcome stays correct.
   *
   * `withTransaction` handles commit retries for UnknownTransactionCommitResult;
   * the loop here covers a conflict surfacing outside that path.
   */
  /**
   * After-commit work, keyed by the session it was registered against.
   *
   * A Map rather than a field on the session so nothing is monkey-patched onto
   * a driver object, and a WeakMap-like lifetime is enforced explicitly: the
   * entry is created by the outermost `run` and deleted in its `finally`, so a
   * session that ends without committing takes its hooks with it.
   */
  private readonly afterCommit = new Map<ClientSession, AfterCommitHook[]>();

  /**
   * Registers work to run AFTER this transaction commits.
   *
   * ===================== THE RULE THIS ENFORCES =====================
   * Inventory correctness comes first, always. A notification that cannot be
   * created must never roll back a stock movement, a purchase receipt or a sale
   * fulfilment — so notification work does not run inside the transaction at
   * all. It runs here, after the commit, where the worst it can do is not
   * happen.
   *
   * A hook that throws is logged and swallowed for the same reason. The phase
   * brief is explicit: push delivery and notification creation are best-effort,
   * and the in-app record is the source of truth for what the user sees.
   * ==================================================================
   *
   * Silently ignored when there is no transaction in progress — a caller that
   * registers against a session this service does not own has nothing to hook.
   */
  onCommitted(session: ClientSession, hook: AfterCommitHook): void {
    this.afterCommit.get(session)?.push(hook);
  }

  async run<T>(
    work: (session: ClientSession) => Promise<T>,
    options: TransactionOptions = {},
  ): Promise<T> {
    this.assertAvailable();

    /**
     * JOINING, not nesting. MongoDB has no nested transactions: starting one on
     * a session that already has an open transaction is an error, and starting a
     * SECOND session would defeat the entire purpose by giving the inner work
     * its own commit boundary.
     *
     * So the work simply runs on the caller's session and the caller commits it.
     * Two consequences worth being explicit about:
     *
     * 1. NO RETRY HERE. The retry belongs to whoever owns the transaction,
     *    because a write conflict discards the WHOLE transaction — retrying an
     *    inner fragment would re-run part of a unit of work whose earlier writes
     *    have already been thrown away. The outermost `run` retries; this path
     *    lets the error propagate so it can.
     *
     * 2. NO CATCHING. An error in here aborts the caller's transaction, which is
     *    exactly right: a receipt whose stock movement failed must not commit.
     */
    if (options.session !== undefined) {
      return work(options.session);
    }

    const session = await this.connection.startSession();
    // Created before the work so `onCommitted` has somewhere to put a hook, and
    // torn down in the `finally` below whatever the outcome.
    this.afterCommit.set(session, []);

    try {
      for (let attempt = 1; attempt <= MAX_TRANSIENT_RETRIES; attempt += 1) {
        try {
          // `withTransaction` returns whatever the callback returns; the cast is
          // needed because its own signature is loosely typed.
          const result = (await session.withTransaction(async () => work(session))) as T;

          // COMMITTED. Only now, and only outside the transaction.
          await this.drainAfterCommit(session);

          return result;
        } catch (error: unknown) {
          const transient =
            hasErrorLabel(error, TRANSIENT_LABEL) || hasErrorLabel(error, UNKNOWN_COMMIT_LABEL);

          if (!transient || attempt === MAX_TRANSIENT_RETRIES) {
            throw error;
          }

          // Deliberately not a warning: a conflict here is the system working
          // as designed under contention, and logging it at warn would fill the
          // log on a busy day with something nobody needs to act on.
          this.logger.debug(
            `Transaction conflict, retrying (attempt ${String(attempt)} of ${String(MAX_TRANSIENT_RETRIES)})`,
          );
        }
      }

      // Unreachable: the loop either returns or throws on its last attempt.
      throw new AppException(
        ErrorCode.INVENTORY_CONFLICT,
        'The operation could not be completed because the stock was being changed concurrently. Please try again.',
        HttpStatus.CONFLICT,
      );
    } finally {
      // An aborted or failed transaction discards its hooks unrun, which is the
      // correct outcome: nothing committed, so there is nothing to announce.
      this.afterCommit.delete(session);
      await session.endSession();
    }
  }

  /**
   * Runs the registered hooks, one at a time, swallowing failures.
   *
   * SEQUENTIAL rather than `Promise.all`: the hooks are notification writes for
   * a handful of positions, and running them in order keeps the load on the
   * database predictable under a large multi-line receipt. Bounded by the
   * number of lines in one transaction, which the DTOs already cap.
   *
   * The list is cleared before draining so a hook that somehow registers
   * another cannot loop.
   */
  private async drainAfterCommit(session: ClientSession): Promise<void> {
    const hooks = this.afterCommit.get(session) ?? [];
    if (hooks.length === 0) return;
    this.afterCommit.set(session, []);

    for (const hook of hooks) {
      try {
        await hook();
      } catch (error: unknown) {
        // Deliberately swallowed. The transaction has committed; the stock is
        // correct; a failed notification must not turn that into an error the
        // caller sees. Logged without any payload — see docs/notifications.md.
        this.logger.error(
          `after-commit hook failed: ${error instanceof Error ? error.message : 'unknown error'}`,
        );
      }
    }
  }

  private async probe(): Promise<TransactionCapability> {
    try {
      const admin = this.connection.db?.admin();
      if (admin === undefined) {
        return { supported: false, topology: 'no connection', serverVersion: 'unknown' };
      }

      const hello = (await admin.command({ hello: 1 })) as Record<string, unknown>;
      const buildInfo = (await admin.command({ buildInfo: 1 })) as Record<string, unknown>;

      const serverVersion = typeof buildInfo['version'] === 'string' ? buildInfo['version'] : 'unknown';
      const major = Number.parseInt(serverVersion.split('.')[0] ?? '', 10);
      const versionOk = Number.isInteger(major) && major >= MIN_TRANSACTION_MAJOR_VERSION;

      const setName = typeof hello['setName'] === 'string' ? hello['setName'] : undefined;
      const isMongos = hello['msg'] === MONGOS_MARKER;

      // A replica set (even a single node) or a sharded cluster can transact.
      // A standalone mongod cannot, at any version.
      const topology = isMongos
        ? 'mongos'
        : setName !== undefined
          ? `replica set "${setName}"`
          : 'standalone';

      return { supported: versionOk && (isMongos || setName !== undefined), topology, serverVersion };
    } catch (error: unknown) {
      // A probe that cannot run means the capability is unknown, and unknown
      // must read as unsupported — assuming otherwise is how partial writes
      // happen.
      this.logger.warn(
        `Could not determine transaction support: ${error instanceof Error ? error.message : String(error)}`,
      );
      return { supported: false, topology: 'probe failed', serverVersion: 'unknown' };
    }
  }
}
