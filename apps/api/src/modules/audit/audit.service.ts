import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import { currentRequestId } from '@/common';
import type { CompanyContext } from '@/modules/authz/authz.types';
import type { AuthUser } from '@/modules/users/dto/auth-user.dto';

import type { AuditAction } from './enums/audit-action.enum';
import { AuditActorType, type AuditTargetType } from './enums/audit-target.enum';
import {
  AUDIT_ACTOR_NAME_MAX_LENGTH,
  AUDIT_SUMMARY_MAX_LENGTH,
  AuditLog,
  type AuditLogDocument,
} from './schemas/audit-log.schema';

/* -------------------------------------------------------------------------- */
/* Metadata bounds                                                            */
/* -------------------------------------------------------------------------- */

/** At most this many keys. An event needing more is describing too much. */
const MAX_METADATA_KEYS = 12;

/** Longest a single metadata string may be before it is trimmed. */
const MAX_METADATA_STRING_LENGTH = 120;

/** Longest a metadata array may be. Beyond this it is a document, not a fact. */
const MAX_METADATA_ARRAY_LENGTH = 20;

/** Ceiling on the serialised metadata object, applied last as a backstop. */
const MAX_METADATA_BYTES = 2_048;

/**
 * Keys that must never be stored, whatever their value.
 *
 * ==================== WHY A DENYLIST AT ALL ====================
 * Metadata is built by server code from values that code already holds, so in
 * principle none of these can appear. This exists because "in principle" is not
 * a control: the cost of one careless `metadata: { ...dto }` in a future phase
 * is a collection full of credentials that no one notices until it is read.
 *
 * Matching is on the NORMALISED key — lowercased with separators removed — so
 * `passwordHash`, `password_hash` and `PASSWORD-HASH` are all the same key. A
 * dropped key is logged by NAME ONLY. Logging the value it was trying to store
 * would be the precise failure this is here to prevent.
 * ===============================================================
 */
const FORBIDDEN_METADATA_KEYS: readonly string[] = [
  'password',
  'passwordhash',
  'accesstoken',
  'refreshtoken',
  'token',
  'pushtoken',
  'expotoken',
  'authorization',
  'secret',
  'apikey',
  'jwt',
  'mongodburi',
  'connectionstring',
  'credential',
  'credentials',
  'sessionsecret',
];

function normaliseKey(key: string): string {
  return key.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function isForbiddenKey(key: string): boolean {
  const normalised = normaliseKey(key);
  return FORBIDDEN_METADATA_KEYS.some((forbidden) => normalised.includes(forbidden));
}

/**
 * Makes one user-supplied fragment safe to put in a summary.
 *
 * ==================== WHAT "SAFE" MEANS HERE ====================
 * Not HTML escaping. Nothing renders a summary as HTML — the mobile client puts
 * it in a `<Text>`, which interprets no markup — and escaping for a context the
 * value never reaches would put `&amp;` in front of a person reading a name.
 *
 * The two real risks are handled instead:
 *
 *   CONTROL CHARACTERS, newlines above all. A summary can end up on a log line
 *   during an audit-write failure, and a value containing a newline could forge
 *   a second line there. Stripped, not escaped.
 *
 *   LENGTH. Every fragment is something somebody typed, and a product name is
 *   only bounded by its own DTO. Truncated with an ellipsis so a long name is
 *   visibly cut rather than silently altered.
 * ================================================================
 */
export function auditText(value: string, max = 60): string {
  const stripped = value.replace(/\p{C}/gu, ' ');
  const collapsed = stripped.replace(/\s+/g, ' ').trim();
  if (collapsed.length <= max) return collapsed;
  return `${collapsed.slice(0, Math.max(0, max - 1))}…`;
}

/* -------------------------------------------------------------------------- */
/* Input                                                                      */
/* -------------------------------------------------------------------------- */

export interface AuditEvent {
  action: AuditAction;
  targetType: AuditTargetType;
  /** The object acted on. String or ObjectId; anything unparseable becomes null. */
  targetId?: Types.ObjectId | string | null;
  /** One readable sentence. Built by the caller from values it already holds. */
  summary: string;
  /** A few structured facts. Sanitised here; see the bounds above. */
  metadata?: Record<string, unknown>;
}

/**
 * The actor, as the SERVER knows them.
 *
 * ==================== WHERE THE VALUE COMES FROM ====================
 * A request-driven call passes the `AuthUser` the JWT guard resolved. There is
 * deliberately no shape here that a request BODY could produce, and no DTO in
 * this application carries an actor field — section 3.
 *
 * `null` means a system event, and the only things that pass it are the
 * development seed scripts in `src/scripts`. That is the honest answer for
 * them: nobody was authenticated, shell access was the authority, and inventing
 * a person to attribute the write to would be worse than saying so.
 * ====================================================================
 */
export type AuditActor = AuthUser | null;

/* -------------------------------------------------------------------------- */
/* Service                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * Writes the audit trail. WRITE-ONLY — reads live in `AuditQueryService`.
 *
 * ==================== TWO RULES THAT SHAPE EVERYTHING ====================
 *
 * 1. IT NEVER THROWS. A business operation that has already committed must not
 *    fail because this collection was unavailable. The alternative — audit
 *    failure rolls the operation back — means an audit outage stops the shop
 *    from selling, which is a worse failure than a missing record and one no
 *    operator would tolerate for long.
 *
 *    The cost is stated rather than hidden: a committed operation can, in a
 *    narrow window, end up with no audit record. It is logged loudly when it
 *    happens. See `docs/audit.md`.
 *
 * 2. IT IS ONLY EVER CALLED AFTER SUCCESS. Nothing in this file knows whether
 *    an operation worked, so the discipline lives at the call sites: an audit
 *    call sits after the write it describes, and for transactional work it
 *    sits in an after-commit hook. A record here asserts that something
 *    happened, and a record for a rolled-back transaction would be a lie in a
 *    collection whose only value is that it is not.
 * ========================================================================
 */
@Injectable()
export class AuditService {
  private readonly logger = new Logger(AuditService.name);

  constructor(
    @InjectModel(AuditLog.name)
    private readonly auditModel: Model<AuditLogDocument>,
  ) {}

  /**
   * Records one event. Resolves whether or not the write succeeded.
   *
   * `void`, not the created document: nothing in the application reads back
   * what it just audited, and returning a document would invite a caller to
   * branch on it — which is how "the sale failed because the audit failed"
   * gets written by accident.
   */
  async record(context: CompanyContext, actor: AuditActor, event: AuditEvent): Promise<void> {
    try {
      await this.auditModel.create(this.build(context, actor, event));
    } catch (error: unknown) {
      /*
       * Logged with the correlation id, the action and the target type, and
       * NOTHING ELSE. Not the summary, not the metadata — the failure of an
       * audit write is not a reason to print the payload it was carrying into a
       * log file that has none of this collection's protections. Section 73.
       */
      this.logger.error(
        `audit write failed [requestId=${currentRequestId() ?? 'none'}] ` +
          `action=${event.action} targetType=${event.targetType} ` +
          `error=${error instanceof Error ? error.name : 'unknown'}`,
      );
    }
  }

  /**
   * Assembles the document. Exported through the service for testing the
   * sanitisation without a database.
   */
  build(
    context: CompanyContext,
    actor: AuditActor,
    event: AuditEvent,
  ): Record<string, unknown> {
    const metadata = sanitiseMetadata(event.metadata, (key) => {
      this.logger.warn(`audit metadata key "${key}" dropped: forbidden by policy`);
    });

    return {
      company: new Types.ObjectId(context.id),
      actorType: actor === null ? AuditActorType.SYSTEM : AuditActorType.USER,
      actor: actor === null ? null : new Types.ObjectId(actor.id),
      // Snapshotted now. See the note on `AuditLog.actorName`.
      ...(actor === null
        ? {}
        : { actorName: auditText(actor.name, AUDIT_ACTOR_NAME_MAX_LENGTH) }),
      // Absent rather than null when the actor holds no membership in this
      // company — a SUPER_ADMIN under the platform grant. Absent is a fact.
      ...(context.membership === undefined ? {} : { actorRole: context.membership.role }),
      action: event.action,
      targetType: event.targetType,
      targetId: toObjectId(event.targetId),
      summary: auditText(event.summary, AUDIT_SUMMARY_MAX_LENGTH),
      ...(metadata === undefined ? {} : { metadata }),
      ...(currentRequestId() === undefined ? {} : { requestId: currentRequestId() }),
    };
  }
}

/* -------------------------------------------------------------------------- */
/* Helpers                                                                    */
/* -------------------------------------------------------------------------- */

function toObjectId(value: Types.ObjectId | string | null | undefined): Types.ObjectId | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Types.ObjectId) return value;
  return Types.ObjectId.isValid(value) ? new Types.ObjectId(value) : null;
}

/**
 * Reduces a metadata object to something bounded, flat and free of secrets.
 *
 * ==================== WHY IT IS THIS STRICT ====================
 * Every rule here answers a specific way the collection could go wrong:
 *
 *   forbidden keys dropped      a credential in the audit trail is a breach
 *                               whose blast radius is "everyone with audit:read"
 *   scalars and flat arrays     a nested object is a document, and a document is
 *                               how "store only the changed fields" becomes
 *                               "store the whole record" one phase later
 *   key count, string length,   an audit row is written on the hot path of a
 *   array length, byte cap      sale; unbounded growth is an outage waiting for
 *                               a large enough input
 *
 * Returns `undefined` rather than `{}` when nothing survives, so the field is
 * absent on the document instead of present and empty.
 * ==============================================================
 */
export function sanitiseMetadata(
  metadata: Record<string, unknown> | undefined,
  onDropped?: (key: string) => void,
): Record<string, unknown> | undefined {
  if (metadata === undefined) return undefined;

  const clean: Record<string, unknown> = {};
  let keys = 0;

  for (const [key, value] of Object.entries(metadata)) {
    if (keys >= MAX_METADATA_KEYS) break;
    if (value === undefined || value === null) continue;

    if (isForbiddenKey(key)) {
      onDropped?.(key);
      continue;
    }

    const sanitised = sanitiseValue(value);
    if (sanitised === undefined) continue;

    clean[key] = sanitised;
    keys += 1;
  }

  if (keys === 0) return undefined;

  // The backstop. Reached only by a pathological input that passed every rule
  // above; dropping keys from the end is crude and is meant to be — this is the
  // branch that must never be the reason a sale fails.
  let serialised = JSON.stringify(clean);
  while (serialised !== undefined && Buffer.byteLength(serialised, 'utf8') > MAX_METADATA_BYTES) {
    const last = Object.keys(clean).pop();
    if (last === undefined) return undefined;
    delete clean[last];
    serialised = JSON.stringify(clean);
  }

  return Object.keys(clean).length === 0 ? undefined : clean;
}

/** Scalars pass, flat arrays of scalars pass, everything else is dropped. */
function sanitiseValue(value: unknown): unknown {
  if (typeof value === 'string') return auditText(value, MAX_METADATA_STRING_LENGTH);
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value === 'boolean') return value;
  if (value instanceof Date) return value.toISOString();
  if (value instanceof Types.ObjectId) return value.toString();

  if (Array.isArray(value)) {
    const items = value
      .slice(0, MAX_METADATA_ARRAY_LENGTH)
      .map((entry) => (typeof entry === 'object' ? undefined : sanitiseValue(entry)))
      .filter((entry) => entry !== undefined);
    return items.length === 0 ? undefined : items;
  }

  // Objects, functions, symbols. Nothing that could carry a document into here.
  return undefined;
}

/**
 * Which of `dto`'s fields actually differ from what is stored.
 *
 * ==================== WHY NAMES AND NOT VALUES ====================
 * Section 12 and section 25: the audit trail records that a price changed, not
 * every price it has ever been. Copying old values here would duplicate the
 * catalog into a collection with different retention, different access control
 * and no schema — and for a customer or a supplier it would duplicate personal
 * data as well.
 *
 * The comparison is against the STORED value, which is what makes a PATCH that
 * resends the current value record nothing. That matters more than it sounds:
 * mobile clients routinely send whole forms back, so without it every save
 * would claim to have changed every field.
 *
 * Ids are compared as strings, so a caller sending `category: "68af..."`
 * against a stored ObjectId compares equal rather than always looking changed.
 * ==================================================================
 */
export function fieldsChanged(
  // `object` rather than an index signature, because the callers pass DTO
  // CLASSES — which have declared properties and no index signature, and would
  // otherwise each need a cast at the call site.
  dto: object,
  current: Record<string, unknown>,
): string[] {
  const changed: string[] = [];

  for (const [key, next] of Object.entries(dto)) {
    if (next === undefined) continue;
    if (!(key in current)) continue;

    const stored = current[key];
    const same =
      stored instanceof Types.ObjectId || next instanceof Types.ObjectId
        ? String(stored) === String(next)
        : stored === next;

    if (!same) changed.push(key);
  }

  return changed;
}

