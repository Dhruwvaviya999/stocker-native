import { HttpStatus, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { createHash } from 'node:crypto';
import { Model, Types, type ClientSession } from 'mongoose';

import { AppException, ErrorCode } from '@/common';
import { AuditService, auditText } from '@/modules/audit/audit.service';
import { AuditAction } from '@/modules/audit/enums/audit-action.enum';
import { AuditTargetType } from '@/modules/audit/enums/audit-target.enum';
import type { CompanyContext } from '@/modules/authz/authz.types';
import { InventoryLocation } from '@/modules/inventory/enums/inventory-location.enum';
import { MovementReferenceType } from '@/modules/inventory/enums/movement-type.enum';
import { InventoryWriteService } from '@/modules/inventory/inventory-write.service';
import type { InventoryMovementDocument } from '@/modules/inventory/schemas/inventory-movement.schema';
import type { InventoryDocument } from '@/modules/inventory/schemas/inventory.schema';
import { TransactionService } from '@/modules/inventory/transaction.service';
import type { AuthUser } from '@/modules/users/dto/auth-user.dto';

import type { SaleStockEventDto } from './dto/sales-request.dto';
import {
  FULFILLABLE_STATUSES,
  RETURNABLE_STATUSES,
  SALE_STATUS_LABEL,
  SaleStatus,
} from './enums/sale-status.enum';
import {
  Sale,
  saleMovementKey,
  type SaleDocument,
  type SaleItem,
} from './schemas/sale.schema';

const DUPLICATE_KEY_ERROR_CODE = 11000;

const KEY_REUSED_MESSAGE =
  'This idempotency key was already used for a different operation. Use a new key.';

/** Which of the two stock events is being performed. */
type EventKind = 'fulfil' | 'return';

/** Everything that differs between fulfilling and returning, in one table. */
interface EventSpec {
  kind: EventKind;
  /** The sub-document path the record lives at. */
  path: 'fulfillment' | 'returnRecord';
  from: ReadonlySet<SaleStatus>;
  to: SaleStatus;
  verb: string;
  /**
   * Whether a retired variant may still move.
   *
   * FALSE for fulfilment: a discontinued line should not be sold. TRUE for a
   * return, because refusing would strand a customer holding goods this company
   * sold them — and would make RETURNED unreachable for any product since
   * withdrawn, leaving FULFILLED as the real terminal state.
   */
  allowInactiveVariant: boolean;
}

const SPECS: Readonly<Record<EventKind, EventSpec>> = {
  fulfil: {
    kind: 'fulfil',
    path: 'fulfillment',
    from: FULFILLABLE_STATUSES,
    to: SaleStatus.FULFILLED,
    verb: 'fulfilled',
    allowInactiveVariant: false,
  },
  return: {
    kind: 'return',
    path: 'returnRecord',
    from: RETURNABLE_STATUSES,
    to: SaleStatus.RETURNED,
    verb: 'returned',
    allowInactiveVariant: true,
  },
};

/** What a completed (or replayed) stock event produced. */
export interface SaleStockOutcome {
  sale: SaleDocument;
  inventory: InventoryDocument[];
  movements: InventoryMovementDocument[];
  /** True when the key had been seen and NOTHING was applied. */
  replayed: boolean;
}

/**
 * Raised inside the transaction when the guarded update did not match because
 * THIS EXACT REQUEST has already been applied.
 *
 * A private signal rather than an error the caller sees: the transaction is
 * abandoned (it has written nothing), and the replay is served from a fresh read
 * outside it. It exists because a MongoDB transaction cannot be used to read
 * after a write error, and because the alternative — committing a transaction
 * that did nothing — reads as success for work that never happened.
 */
class ReplayRequired extends Error {
  constructor() {
    super('replay');
    this.name = 'ReplayRequired';
    Object.setPrototypeOf(this, ReplayRequired.prototype);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/**
 * Whether a duplicate-key error came from THIS specific index.
 *
 * A blanket `code === 11000` is not good enough inside a sales transaction,
 * which can raise a duplicate from several unique indexes: the sale's two
 * idempotency indexes, the ledger's `(company, idempotencyKey, type)`, and
 * inventory's `(company, variant, location)` during an upsert race. Only the
 * matching sale index means "somebody already did this".
 */
function isDuplicateKeyOn(value: unknown, fields: readonly string[]): boolean {
  if (!isRecord(value) || value['code'] !== DUPLICATE_KEY_ERROR_CODE) return false;

  const keyPattern = value['keyPattern'];
  if (!isRecord(keyPattern)) {
    // Some driver versions and error shapes omit keyPattern. Falling back to the
    // message keeps the discrimination rather than widening to "any duplicate",
    // which is the failure this function exists to prevent.
    const message = typeof value['errmsg'] === 'string' ? value['errmsg'] : '';
    return fields.every((field) => message.includes(field));
  }

  return Object.keys(keyPattern).sort().join(',') === [...fields].sort().join(',');
}

/**
 * Moving stock for a sale: fulfilment and returns.
 *
 * THE MOST IMPORTANT INVARIANT IN PHASE 7, and the reason this is its own
 * service: one fulfilment changes THREE things —
 *
 *   the sale        its status, and the record of what moved
 *   the inventory   the stock itself
 *   the ledger      the movements that explain the stock
 *
 * — and they must all commit or none of them. A sale marked fulfilled whose
 * stock never left, or stock issued with no sale recording it, is the kind of
 * silent divergence that only surfaces when somebody counts a shelf.
 *
 * So THIS service opens the transaction and hands its session to the inventory
 * engine, rather than the engine opening one of its own. Stock is still moved
 * ONLY by `InventoryWriteService` — see `issueStockInSession` and
 * `returnStockInSession`. Nothing here touches an inventory collection, and it
 * must stay that way.
 *
 * ALL OR NOTHING ACROSS LINES. A sale of three items issues all three or none;
 * if the third is short, the first two are rolled back with it. There is no
 * partial fulfilment in Phase 7 — see `docs/sales.md`.
 *
 * @see docs/sales.md — "Fulfilment and inventory atomicity"
 */
@Injectable()
export class SalesFulfillmentService {
  constructor(
    @InjectModel(Sale.name)
    private readonly saleModel: Model<SaleDocument>,
    private readonly inventory: InventoryWriteService,
    private readonly transactions: TransactionService,
    private readonly audit: AuditService,
  ) {}

  /** CONFIRMED → FULFILLED. Issues the stock. */
  async fulfil(
    context: CompanyContext,
    actor: AuthUser,
    saleId: string,
    dto: SaleStockEventDto,
  ): Promise<SaleStockOutcome> {
    return this.applyStockEvent(SPECS.fulfil, context, actor, saleId, dto);
  }

  /** FULFILLED → RETURNED. Puts the stock back. */
  async returnSale(
    context: CompanyContext,
    actor: AuthUser,
    saleId: string,
    dto: SaleStockEventDto,
  ): Promise<SaleStockOutcome> {
    return this.applyStockEvent(SPECS.return, context, actor, saleId, dto);
  }

  /* ---------------------------------------------------------------------- */
  /* The one implementation                                                 */
  /* ---------------------------------------------------------------------- */

  /**
   * Fulfilment and returns are the same operation with the sign flipped, so they
   * share one implementation rather than two that would drift apart on the
   * details that matter — the transaction boundary, the idempotency contract,
   * the conditional status guard.
   */
  private async applyStockEvent(
    spec: EventSpec,
    context: CompanyContext,
    actor: AuthUser,
    saleId: string,
    dto: SaleStockEventDto,
  ): Promise<SaleStockOutcome> {
    // Refused up front when the deployment cannot make this atomic. 503, and
    // nothing is written — see TransactionService for why there is no
    // compensating fallback.
    this.transactions.assertAvailable();

    const sale = await this.loadSale(context, saleId);
    const digest = this.fingerprint(spec.kind, sale, dto.location);

    /**
     * THE REPLAY CHECK COMES BEFORE THE STATUS CHECK, and the order is not
     * arbitrary.
     *
     * A successful fulfilment moves the sale OUT of the only state it can be
     * fulfilled from. So by the time a client retries, the status assertion
     * would reject their own completed work as an invalid transition — the retry
     * they were told was safe would look like a mistake. Asking "have I already
     * done this?" before "am I allowed to do this?" is what makes the key mean
     * anything.
     *
     * A pure read, so it runs before the transaction: no reason to open one to
     * discover that nothing needs doing. The race this cannot settle — two
     * identical requests neither able to see the other — is settled inside.
     */
    const replay = await this.findReplay(spec, context, dto.idempotencyKey, digest);
    if (replay !== null) return replay;

    this.assertStatus(sale, spec);

    /**
     * Movement ids minted UP FRONT, before the transaction opens.
     *
     * They are written into the sale's stock-event record in the SAME update
     * that sets it, so the record and the ledger entries it names are consistent
     * the instant either exists. Minting them in this closure rather than inside
     * the callback also means a write-conflict retry reuses the same ids instead
     * of generating a fresh set.
     */
    const movementIds = new Map<string, Types.ObjectId>(
      sale.items.map((item) => [item._id.toString(), new Types.ObjectId()]),
    );

    try {
      return await this.transactions.run(async (session) => {
        /**
         * Re-read and re-digest INSIDE the transaction.
         *
         * The digest above was computed from a read taken before the transaction
         * opened, and it is what gets STORED as the idempotency contract. If the
         * sale changed in between, storing the older digest would record a
         * fingerprint describing a version of the sale that was never fulfilled —
         * and a later retry of the real request would then look like key reuse.
         *
         * A sale's lines are frozen once it leaves DRAFT, so a mismatch here is
         * close to unreachable. It is checked anyway because "close to
         * unreachable" is exactly the kind of assumption that stops being true.
         */
        const fresh = await this.saleModel
          .findOne({ _id: sale._id, company: new Types.ObjectId(context.id) })
          .session(session)
          .exec();

        if (fresh === null) {
          throw new AppException(ErrorCode.SALE_NOT_FOUND, 'Sale not found.', HttpStatus.NOT_FOUND);
        }

        if (this.fingerprint(spec.kind, fresh, dto.location) !== digest) {
          throw new AppException(
            ErrorCode.SALE_INVALID_STATUS,
            'This sale changed while the request was in flight. Reload and try again.',
            HttpStatus.CONFLICT,
          );
        }

        const updated = await this.claim(
          session,
          spec,
          context,
          actor,
          fresh,
          dto,
          digest,
          movementIds,
        );

        const inventory: InventoryDocument[] = [];
        const movements: InventoryMovementDocument[] = [];

        // Deterministic order, by variant. Two concurrent sales that share
        // variants then take them in the same sequence, which turns a possible
        // mutual abort into one clean wait — the same reason lock ordering is
        // conventional anywhere else.
        const lines = [...updated.items].sort((a, b) =>
          a.variant.toString().localeCompare(b.variant.toString()),
        );

        for (const line of lines) {
          const outcome = await this.moveLine(
            session,
            spec,
            context,
            actor,
            updated,
            line,
            dto,
            digest,
            movementIds,
          );
          inventory.push(...outcome.inventory);
          movements.push(...outcome.movements);
        }

        /*
         * ============ ONE RECORD, AND ONLY FOR A REAL FULFILMENT ============
         * Registered as an after-commit hook, which gives three properties this
         * operation specifically needs — sections 16, 20, 21, 54 and 56:
         *
         *  - A fulfilment that fails on the third line, because there is not
         *    enough stock, aborts the whole transaction and discards this hook
         *    with it. No SALE_FULFILLED record for a sale that was not.
         *  - A REPLAY never reaches here: `applyStockEvent` catches the claim
         *    conflict and returns the winner's stored result without entering
         *    the transaction body again. So a retried fulfilment produces one
         *    record, not two.
         *  - Two CONCURRENT fulfilments of one sale both try the same guarded
         *    claim; one commits, the other is turned into a replay. One record.
         *
         * The stock lines are NOT audited individually. `issueStockInSession`
         * moves the stock on this session and deliberately does not record — a
         * three-line sale is one act by one person, and three extra records
         * would make the trail describe the implementation instead of the
         * event. The ledger holds the per-line detail.
         */
        const unitCount = updated.items.reduce((sum, item) => sum + item.quantity, 0);
        this.transactions.onCommitted(session, async () => {
          await this.audit.record(context, actor, {
            action:
              spec.kind === 'fulfil' ? AuditAction.SALE_FULFILLED : AuditAction.SALE_RETURNED,
            targetType: AuditTargetType.SALE,
            targetId: updated._id,
            summary:
              `${spec.kind === 'fulfil' ? 'Fulfilled' : 'Returned'} sale ` +
              `${auditText(updated.salesOrderNumber, 40)} at ${dto.location}`,
            metadata: {
              salesOrderNumber: updated.salesOrderNumber,
              location: dto.location,
              itemCount: updated.items.length,
              unitCount,
              ...(updated.customer === undefined
                ? {}
                : { customerId: updated.customer.toString() }),
            },
          });
        });

        return { sale: updated, inventory, movements, replayed: false };
      });
    } catch (error: unknown) {
      // Either the guarded update told us this exact request already landed, or
      // the unique index did. Both mean the same thing: read the winner's result
      // and hand back the same logical answer, so every caller of a concurrent
      // burst succeeds rather than all but one getting a conflict.
      const isReplay =
        error instanceof ReplayRequired ||
        isDuplicateKeyOn(error, ['company', `${spec.path}.idempotencyKey`]);

      if (!isReplay) throw error;

      const raced = await this.findReplay(spec, context, dto.idempotencyKey, digest);
      if (raced === null) {
        // The duplicate was not ours after all.
        throw error;
      }
      return raced;
    }
  }

  /**
   * Claims the sale for this event, or explains why it cannot be claimed.
   *
   * ONE CONDITIONAL UPDATE does the whole state transition: it sets the status
   * AND the stock-event record together, guarded on the sale still being in a
   * valid from-state AND on the record being absent. That second clause is what
   * makes the operation once-only — status alone would not, because two requests
   * racing on a CONFIRMED sale could both read it as valid.
   *
   * A NON-MATCH IS NOT AN ERROR BY ITSELF. It means the world moved, and the
   * re-read below decides which way: somebody else fulfilled this sale, or THIS
   * request already did and is being retried. Distinguishing those two is the
   * entire point — reporting a conflict for a caller's own successful retry would
   * make the idempotency key useless exactly when it matters.
   */
  private async claim(
    session: ClientSession,
    spec: EventSpec,
    context: CompanyContext,
    actor: AuthUser,
    sale: SaleDocument,
    dto: SaleStockEventDto,
    digest: string,
    movementIds: ReadonlyMap<string, Types.ObjectId>,
  ): Promise<SaleDocument> {
    const company = new Types.ObjectId(context.id);

    const record = {
      idempotencyKey: dto.idempotencyKey,
      requestFingerprint: digest,
      location: dto.location,
      // Taken from the authenticated request, never from the body — a client
      // cannot attribute a fulfilment to somebody else.
      by: new Types.ObjectId(actor.id),
      at: new Date(),
      ...(dto.notes === undefined ? {} : { notes: dto.notes }),
      movements: sale.items.map((item) => movementIds.get(item._id.toString())!),
    };

    const updated = await this.saleModel
      .findOneAndUpdate(
        {
          _id: sale._id,
          company,
          status: { $in: [...spec.from] },
          // The once-only guard. Its absence is the claim.
          [spec.path]: { $exists: false },
        },
        { $set: { status: spec.to, [spec.path]: record } },
        { returnDocument: 'after', session },
      )
      .exec();

    if (updated !== null) return updated;

    // Did not match. Read it back IN SESSION to say why — safe, because nothing
    // errored, the update simply found no document.
    const current = await this.saleModel
      .findOne({ _id: sale._id, company })
      .session(session)
      .exec();

    if (current === null) {
      throw new AppException(ErrorCode.SALE_NOT_FOUND, 'Sale not found.', HttpStatus.NOT_FOUND);
    }

    const existing = current[spec.path];

    if (existing !== undefined && existing !== null) {
      if (existing.idempotencyKey !== dto.idempotencyKey) {
        // Somebody else got there first with their own key.
        throw new AppException(
          ErrorCode.SALE_INVALID_STATUS,
          `This sale has already been ${spec.verb}.`,
          HttpStatus.CONFLICT,
        );
      }

      if (existing.requestFingerprint !== digest) {
        throw new AppException(
          ErrorCode.IDEMPOTENCY_KEY_REUSED,
          KEY_REUSED_MESSAGE,
          HttpStatus.CONFLICT,
        );
      }

      // Same key, same request: this caller's own work, already committed by the
      // attempt that won the race. Abandon this transaction and replay outside.
      throw new ReplayRequired();
    }

    throw new AppException(
      ErrorCode.SALE_INVALID_STATUS,
      `A sale that is ${SALE_STATUS_LABEL[current.status].toLowerCase()} cannot be ${spec.verb}.`,
      HttpStatus.CONFLICT,
    );
  }

  /**
   * Moves one line's stock through the inventory engine.
   *
   * THE ONLY WAY STOCK MOVES IN THIS MODULE. Runs on the caller's session, so it
   * commits with the sale or not at all — and an INSUFFICIENT_STOCK refusal from
   * `applyDecrease` aborts the whole transaction, taking every earlier line with
   * it. That is what "no partial fulfilment" actually means in code.
   */
  private async moveLine(
    session: ClientSession,
    spec: EventSpec,
    context: CompanyContext,
    actor: AuthUser,
    sale: SaleDocument,
    line: SaleItem,
    dto: SaleStockEventDto,
    digest: string,
    movementIds: ReadonlyMap<string, Types.ObjectId>,
  ) {
    const input = {
      variantId: line.variant.toString(),
      location: dto.location,
      quantity: line.quantity,
      // Derived per LINE. Every line writes a movement of the same type, so one
      // key for the whole sale would violate the ledger's unique index on the
      // second line of any multi-line sale.
      idempotencyKey: saleMovementKey(spec.kind, sale._id, line._id),
      requestFingerprint: digest,
      reason: dto.notes,
      referenceType: MovementReferenceType.SALE,
      referenceId: sale._id,
      movementId: movementIds.get(line._id.toString())!,
      allowInactiveVariant: spec.allowInactiveVariant,
      // `unitCostPaise` is deliberately NOT set. It records what stock COST when
      // it arrived, and a sale's price is what it SOLD for — writing the selling
      // price there would poison any future cost valuation with revenue. The
      // sale itself holds the price, and the movement references the sale.
    };

    try {
      return await (spec.kind === 'fulfil'
        ? this.inventory.issueStockInSession(session, context, actor, input)
        : this.inventory.returnStockInSession(session, context, actor, input));
    } catch (error: unknown) {
      /**
       * Say WHICH line is short.
       *
       * The engine reports "Only 4 available at Shop" because it knows about one
       * variant and nothing about sales. On a five-line sale that sentence is
       * almost useless — the person has to go and check every line to find the
       * one that failed. This service holds the line, so it adds it.
       *
       * Only the message and details are enriched; the code and status are the
       * engine's, so every existing client keeps working.
       */
      if (error instanceof AppException && error.code === ErrorCode.INSUFFICIENT_STOCK) {
        throw new AppException(
          ErrorCode.INSUFFICIENT_STOCK,
          `${error.message} Needed ${String(line.quantity)} for one of the items on this sale.`,
          HttpStatus.CONFLICT,
          [
            ...(error.details ?? []),
            {
              field: 'saleItem',
              constraints: [
                `saleItem ${line._id.toString()}`,
                `variant ${line.variant.toString()}`,
                `required ${String(line.quantity)}`,
              ],
            },
          ],
        );
      }
      throw error;
    }
  }

  /* ---------------------------------------------------------------------- */
  /* Idempotency                                                            */
  /* ---------------------------------------------------------------------- */

  /**
   * A stable digest of what the caller asked for.
   *
   * Includes the OPERATION, so a fulfilment and a return of the same sale to the
   * same location never digest identically — without it, reusing one key across
   * both would look like a matching replay rather than the reuse it is.
   *
   * The lines come from the STORED sale, not the request: fulfilment takes no
   * item list, and the sale's lines are frozen once it leaves DRAFT, so the
   * digest is stable across retries. Sorted, so it does not depend on array
   * order. `notes` is excluded — a human remark, not part of what the event did.
   */
  private fingerprint(kind: EventKind, sale: SaleDocument, location: InventoryLocation): string {
    const lines = sale.items
      .map((item) => `${item._id.toString()}:${String(item.quantity)}`)
      .sort()
      .join(',');

    return createHash('sha256')
      .update([kind, sale._id.toString(), location, lines].join('|'))
      .digest('hex');
  }

  /**
   * Looks for an event already recorded under this key.
   *
   * Searched by KEY ACROSS SALES, not within the one being acted on. A key reused
   * on a different sale must be reported as reuse — searching only this sale
   * would miss it entirely and let the unique index raise a raw duplicate-key
   * error instead.
   *
   * Returns null when the key is unused, the original result when it matches, and
   * throws when the key was used for something else.
   */
  private async findReplay(
    spec: EventSpec,
    context: CompanyContext,
    idempotencyKey: string,
    digest: string,
  ): Promise<SaleStockOutcome | null> {
    const company = new Types.ObjectId(context.id);

    const existing = await this.saleModel
      .findOne({ company, [`${spec.path}.idempotencyKey`]: idempotencyKey })
      .exec();

    if (existing === null) {
      /**
       * Not used for THIS operation — but it may have been used for the other
       * one. Fulfilment and returns keep separate indexes, so nothing at the
       * database level would stop one key meaning both, and the caller would get
       * two silent successes for what they believe is one operation.
       *
       * Checked here rather than by a combined index, which would need an
       * awkward shared path on the document purely to serve the constraint.
       */
      const otherPath = spec.path === 'fulfillment' ? 'returnRecord' : 'fulfillment';
      const elsewhere = await this.saleModel
        .findOne({ company, [`${otherPath}.idempotencyKey`]: idempotencyKey })
        .select({ _id: 1 })
        .exec();

      if (elsewhere !== null) {
        throw new AppException(
          ErrorCode.IDEMPOTENCY_KEY_REUSED,
          KEY_REUSED_MESSAGE,
          HttpStatus.CONFLICT,
        );
      }

      return null;
    }

    const record = existing[spec.path];
    if (record === undefined || record === null) return null;

    if (record.requestFingerprint !== digest) {
      // Either a different sale, a different location, or different lines. All
      // are the same client bug: one key, two operations.
      throw new AppException(
        ErrorCode.IDEMPOTENCY_KEY_REUSED,
        KEY_REUSED_MESSAGE,
        HttpStatus.CONFLICT,
      );
    }

    /**
     * The sale as it stands NOW, and the stock as it stands now.
     *
     * A client that has just retried needs to know what is true at this moment —
     * a fulfilment that has since been returned should read as RETURNED, not as
     * the FULFILLED it was when the key was first used. Handing back the state
     * captured at the time, labelled as current, would be worse than saying
     * plainly that this was a replay.
     */
    const movements = await this.movementsFor(company, record.movements);
    const inventory = await this.currentPositions(company, existing, record.location);

    return { sale: existing, inventory, movements, replayed: true };
  }

  /** The ledger entries this event produced, by the ids the sale stored. */
  private async movementsFor(
    company: Types.ObjectId,
    ids: readonly Types.ObjectId[],
  ): Promise<InventoryMovementDocument[]> {
    if (ids.length === 0) return [];
    const model = this.saleModel.db.model<InventoryMovementDocument>('InventoryMovement');
    return model
      .find({ _id: { $in: [...ids] }, company })
      .sort({ createdAt: 1, _id: 1 })
      .exec();
  }

  /** CURRENT stock at the event's location for the variants it touched. */
  private async currentPositions(
    company: Types.ObjectId,
    sale: SaleDocument,
    location: InventoryLocation,
  ): Promise<InventoryDocument[]> {
    const variants = [...new Set(sale.items.map((item) => item.variant.toString()))].map(
      (id) => new Types.ObjectId(id),
    );

    const model = this.saleModel.db.model<InventoryDocument>('Inventory');
    return model.find({ company, variant: { $in: variants }, location }).exec();
  }

  /* ---------------------------------------------------------------------- */
  /* Helpers                                                                */
  /* ---------------------------------------------------------------------- */

  private async loadSale(context: CompanyContext, saleId: string): Promise<SaleDocument> {
    if (!Types.ObjectId.isValid(saleId)) {
      throw new AppException(ErrorCode.SALE_NOT_FOUND, 'Sale not found.', HttpStatus.NOT_FOUND);
    }

    // The company is part of the FILTER rather than compared after loading: a
    // load-then-check is one forgotten `if` away from a cross-tenant write, and
    // this is the write that moves stock.
    const sale = await this.saleModel
      .findOne({ _id: new Types.ObjectId(saleId), company: new Types.ObjectId(context.id) })
      .exec();

    if (sale === null) {
      throw new AppException(ErrorCode.SALE_NOT_FOUND, 'Sale not found.', HttpStatus.NOT_FOUND);
    }

    return sale;
  }

  private assertStatus(sale: SaleDocument, spec: EventSpec): void {
    if (spec.from.has(sale.status)) return;

    throw new AppException(
      ErrorCode.SALE_INVALID_STATUS,
      `A sale that is ${SALE_STATUS_LABEL[sale.status].toLowerCase()} cannot be ${spec.verb}.`,
      HttpStatus.CONFLICT,
    );
  }
}

