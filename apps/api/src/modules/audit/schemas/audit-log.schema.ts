import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { type HydratedDocument, SchemaTypes, Types } from 'mongoose';

import { CompanyRole } from '@/modules/companies/enums/company-role.enum';

import { AuditAction } from '../enums/audit-action.enum';
import { AuditActorType, AuditTargetType } from '../enums/audit-target.enum';

/**
 * Caps, applied by the schema AND by the service that builds these values.
 *
 * Two layers rather than one because they fail differently. The service caps so
 * a long product name produces a trimmed summary instead of a rejected write;
 * the schema caps so a future caller that skips the service cannot store a
 * megabyte. Neither is decoration — every string here is built from values a
 * user typed, and a document size limit reached by accident is an outage.
 */
export const AUDIT_SUMMARY_MAX_LENGTH = 240;
export const AUDIT_ACTOR_NAME_MAX_LENGTH = 120;
export const AUDIT_REQUEST_ID_MAX_LENGTH = 64;

/** Drops the version key and renames `_id` to the `id` clients use. */
function toClientJson(_doc: unknown, ret: Record<string, unknown>): Record<string, unknown> {
  const { _id, __v: _version, ...rest } = ret;
  return _id === undefined ? rest : { id: String(_id), ...rest };
}

/**
 * One administrative or business event. APPEND-ONLY.
 *
 * ==================== WHAT THIS IS FOR ====================
 * "Who performed an important action?" — and nothing else. Three systems in
 * this application look superficially similar and answer different questions,
 * and collapsing them would make all three worse:
 *
 *   InventoryMovement   what happened to STOCK. A ledger: quantities, before
 *                       and after, reconcilable to the number on the shelf.
 *   Notification        what a PERSON was told, and whether they have read it.
 *   Application logs    what happened technically inside the API. Ephemeral by
 *                       design — rotated, dropped on redeploy, per-instance.
 *   AuditLog            who did what, in which company, when, on what request.
 *
 * The last one is the only one that is persistent business history about
 * PEOPLE. It is why this is a collection and not a log line: a log that rotates
 * away next Tuesday cannot answer a question asked in March.
 * ==========================================================
 *
 * ==================== IMMUTABLE ====================
 * Nothing updates a record here. There is no `PATCH /audit-logs/:id`, no
 * `DELETE /audit-logs/:id`, and no service method that writes to an existing
 * document — the update hooks below refuse it at the Mongoose layer too. An
 * action recorded in error is not corrected by editing the record; the
 * corrective business operation writes its own record, and both remain.
 *
 * The honest limit of that guarantee: MongoDB itself does not enforce
 * append-only. Somebody with database credentials can rewrite this collection,
 * and nothing in the application would know. See `docs/audit.md`.
 * ===================================================
 */
@Schema({
  collection: 'audit_logs',
  // `createdAt` only. An `updatedAt` on an append-only collection would be a
  // field that can never change, advertising an operation that must not exist.
  timestamps: { createdAt: true, updatedAt: false },
  toJSON: { virtuals: false, versionKey: false, transform: toClientJson },
  toObject: { virtuals: false, versionKey: false, transform: toClientJson },
})
export class AuditLog {
  /**
   * The company this event belongs to. REQUIRED, always, with no exceptions.
   *
   * ============ WHY THERE IS NO NULL COMPANY ============
   * Every query in this module filters on it, so a record without one could
   * never be read back — and a write-only row is not history, it is litter.
   * More importantly, "every audit record belongs to exactly one company" is a
   * property that can be stated, tested and relied on. The moment nullable
   * company rows exist, tenant isolation stops being an invariant and becomes a
   * thing each query has to remember.
   *
   * The cost is real and is documented rather than hidden: platform-level
   * events with no company — a login, a token refresh, a per-user notification
   * preference — have no home here and are not audited in Phase 14. See
   * `docs/audit.md`.
   * ======================================================
   */
  /*
   * NO `index: true` here, deliberately.
   *
   * `company` is the first key of every compound index below, and a single-field
   * index on it would be a strict prefix of all four — served by none of the
   * queries this module issues, paid for on every write. The measurement that
   * caught it is in `docs/audit.md`: the harness listed `company_1` alongside
   * the compound indexes and no plan ever chose it.
   */
  @Prop({ type: SchemaTypes.ObjectId, ref: 'Company', required: true })
  company!: Types.ObjectId;

  /** Whether a person or the server caused this. See {@link AuditActorType}. */
  @Prop({
    type: String,
    enum: Object.values(AuditActorType),
    required: true,
    default: AuditActorType.USER,
  })
  actorType!: AuditActorType;

  /**
   * WHO. Null only when `actorType` is SYSTEM.
   *
   * Taken from the authenticated request context by the service that records
   * the event — never from a request body. A client cannot name the actor, and
   * there is no field on any DTO through which it could try.
   *
   * Deliberately NOT a populated reference on read: see `actorName`.
   */
  @Prop({ type: SchemaTypes.ObjectId, ref: 'User', required: false, default: null })
  actor!: Types.ObjectId | null;

  /**
   * The actor's name AS IT WAS, copied at the moment of the event.
   *
   * ============ WHY A SNAPSHOT, AND WHY ONLY THE NAME ============
   * Reading the User document at display time would answer a different
   * question. "Rahul changed a price" has to keep saying Rahul after the account
   * is renamed, deactivated or deleted — an audit trail whose names move under
   * it is not evidence of anything.
   *
   * The name, and not the email. The email is a stronger identifier and a
   * direct piece of personal data, and `actor` already holds a stable id for
   * anyone who needs to resolve the account. Section 60 is explicit that the
   * audit collection must not become a second copy of the user directory, and
   * a name is what a human reading a feed actually needs.
   * ===============================================================
   */
  @Prop({ type: String, required: false, maxlength: AUDIT_ACTOR_NAME_MAX_LENGTH })
  actorName?: string;

  /**
   * The actor's role IN THIS COMPANY at the time, snapshotted for the same
   * reason as the name: a demotion tomorrow must not rewrite what authority an
   * action was taken under today.
   *
   * Absent when the actor held no membership — a SUPER_ADMIN acting under the
   * narrow platform grant. Absent is meaningful there and is not the same as
   * unknown; see `SUPER_ADMIN_COMPANY_PERMISSIONS`.
   */
  @Prop({ type: String, enum: Object.values(CompanyRole), required: false })
  actorRole?: CompanyRole;

  /**
   * WHAT happened, from the closed vocabulary.
   *
   * Not indexed on its own: no query in this module asks for an action across
   * every company, and the one that asks within a company is served by
   * `{company, action, createdAt, _id}` below.
   */
  @Prop({ type: String, enum: Object.values(AuditAction), required: true })
  action!: AuditAction;

  /** What KIND of thing it happened to. */
  @Prop({ type: String, enum: Object.values(AuditTargetType), required: true })
  targetType!: AuditTargetType;

  /**
   * WHICH one. A soft reference: never populated, and no `ref` on purpose.
   *
   * An audit record must stay readable after its target is deleted, and a join
   * that comes back null would turn a historical fact into an empty row. The
   * `summary` carries the readable identity instead.
   */
  @Prop({ type: SchemaTypes.ObjectId, required: false, default: null })
  targetId!: Types.ObjectId | null;

  /**
   * One sentence a person can read without looking anything up.
   *
   * "Priya changed Rahul's role from STAFF to MANAGER". This is the field the
   * feed renders and the field search matches, and it is what makes a record
   * survive the deletion of everything it refers to.
   *
   * Assembled by server code from values it already holds. Never interpolated
   * from a raw request body, and every user-supplied fragment inside it is
   * normalised first — see `summarise` in `audit.service.ts`.
   */
  @Prop({ type: String, required: true, maxlength: AUDIT_SUMMARY_MAX_LENGTH })
  summary!: string;

  /**
   * A few structured facts, for the questions a sentence cannot answer.
   *
   * ============ WHAT MAY NOT GO IN HERE ============
   * Not the request body. Not a before/after copy of the document. Not
   * credentials, tokens, connection strings or push tokens. Not personal data
   * that an id would serve equally well — a customer's phone number is not
   * evidence of anything an auditor needs and duplicating it here creates a
   * second place it can leak from.
   *
   * What DOES belong: the handful of values that make the event actionable —
   * a quantity, a location, a previous and new role, a list of changed field
   * NAMES. Sections 11, 12, 60 and 61.
   *
   * Enforced rather than asked for: `AuditService.record` drops forbidden keys,
   * caps the key count, the string lengths and the serialised size, and refuses
   * nested objects. `Mixed` is the storage type; it is not a licence.
   * ================================================
   */
  @Prop({ type: SchemaTypes.Mixed, required: false })
  metadata?: Record<string, unknown>;

  /**
   * The id of the HTTP request that caused this, when there was one.
   *
   * The same value the response returned in `X-Request-Id` and the same value
   * on every application log line for that request — so an audit record, a log
   * line and a support conversation all name the same string. There is no second
   * id and no generator here; see `common/request-id.ts`.
   *
   * Absent for anything not driven by a request, and for a request that somehow
   * ran without the context middleware.
   */
  @Prop({ type: String, required: false, maxlength: AUDIT_REQUEST_ID_MAX_LENGTH })
  requestId?: string;

  /** Set by `timestamps`. WHEN. Declared so the type carries it. */
  createdAt!: Date;
}

export type AuditLogDocument = HydratedDocument<AuditLog>;

export const AuditLogSchema = SchemaFactory.createForClass(AuditLog);

/* -------------------------------------------------------------------------- */
/* Immutability                                                               */
/* -------------------------------------------------------------------------- */

/**
 * Refuses every update path Mongoose offers.
 *
 * The API surface already has no route that could reach one — this is the layer
 * below, so that a future service method calling `auditModel.updateOne(...)`
 * fails on the first test run rather than silently rewriting history.
 *
 * Deletes are NOT hooked, and that is a deliberate limit rather than an
 * oversight: the test suite truncates collections between cases through
 * `deleteMany`, and a hook that broke that would be turned off within a week,
 * which is worse than not having one. Deletion is prevented where it can
 * actually be prevented — there is no service method and no route.
 */
const IMMUTABLE_MESSAGE =
  'Audit records are append-only. Record a new event instead of changing an old one.';

// Written out one by one rather than looped: Mongoose types each hook name
// separately, and a loop over the union collapses the callback type. Thrown
// rather than passed to `next`, which is the same rejection with one fewer
// signature to get right.
function refuse(): never {
  throw new Error(IMMUTABLE_MESSAGE);
}

AuditLogSchema.pre('updateOne', refuse);
AuditLogSchema.pre('updateMany', refuse);
AuditLogSchema.pre('findOneAndUpdate', refuse);
AuditLogSchema.pre('replaceOne', refuse);

/* -------------------------------------------------------------------------- */
/* Indexes                                                                    */
/* -------------------------------------------------------------------------- */

/*
 * ============ HOW THESE WERE CHOSEN ============
 * Four filters exist on the audit feed — action, target type, actor and a date
 * range — and one sort, `{ createdAt: -1, _id: -1 }`. That is four candidate
 * compound indexes plus the unfiltered default, and creating all five because
 * the list has five rows would be exactly the blind indexing Phase 13 spent its
 * time undoing.
 *
 * Every index below ends in `_id`, because the sort does. MongoDB serves a sort
 * from an index only when the index covers the WHOLE sort key, and `_id` is not
 * implied — an index stopping at `createdAt` forces a blocking in-memory sort of
 * every matching record on every page. That defect is what Phase 13's follow-up
 * measured at 20,006 keys and 92ms per page on the movement feed; it is not
 * repeated here.
 *
 * The date range needs no index of its own: it is a range on `createdAt`, which
 * is the sort key, so it is served as a bound on whichever index the equality
 * filter selected.
 *
 * Measured plans for each of these are in `docs/audit.md`.
 */

/**
 * The default feed: "what has happened in this company lately", newest first.
 *
 * Also the index that serves a date range with no other filter, since the range
 * is a bound on `createdAt` directly.
 */
AuditLogSchema.index({ company: 1, createdAt: -1, _id: -1 });

/**
 * One action, newest first — "show me every role change".
 *
 * The most-used filter on an audit screen by some distance: an investigation
 * starts from a KIND of event far more often than from a person, because the
 * question is usually "who did this" rather than "what did they do".
 */
AuditLogSchema.index({ company: 1, action: 1, createdAt: -1, _id: -1 });

/**
 * One actor, newest first — "everything Rahul did".
 *
 * The second question of every investigation, asked immediately after the
 * first one identifies somebody.
 */
AuditLogSchema.index({ company: 1, actor: 1, createdAt: -1, _id: -1 });

/**
 * One target type, newest first — "every catalog change".
 *
 * Earns its place because the action vocabulary is fine-grained: asking for
 * "anything that happened to products" through the action filter means
 * selecting four separate actions, and a caller that instead sent four filter
 * values would be a query this API deliberately does not offer.
 */
AuditLogSchema.index({ company: 1, targetType: 1, createdAt: -1, _id: -1 });

/*
 * NOT CREATED, and each for a reason:
 *
 *   (company, targetId)         a specific target is reached from the object it
 *                               belongs to, not by scanning the audit feed. No
 *                               screen offers that filter, so an index for it
 *                               would be write cost for a query nobody makes.
 *   (company, requestId)        correlation runs the other way: from an audit
 *                               record TO the logs. The API exposes the id and
 *                               does not filter on it.
 *   text index on summary       search here is a bounded, escaped substring
 *                               match inside a company. A text index would be a
 *                               second matching semantics for the same field
 *                               and a much larger collection.
 *   TTL on createdAt            retention is a business decision, not a default.
 *                               Section 67: nothing here deletes anything.
 */
