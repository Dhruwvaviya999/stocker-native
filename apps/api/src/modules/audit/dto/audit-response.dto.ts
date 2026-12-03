import type { CompanyRole } from '@/modules/companies/enums/company-role.enum';

import type { AuditAction } from '../enums/audit-action.enum';
import type { AuditActorType, AuditTargetType } from '../enums/audit-target.enum';
import type { AuditLogDocument } from '../schemas/audit-log.schema';

/**
 * Who an event is attributed to, as a client sees it.
 *
 * The name is the SNAPSHOT taken when the event happened, not a lookup of the
 * account as it is now — see `AuditLog.actorName`. `null` for a system event,
 * which the client renders as "System" rather than as a blank.
 */
export interface AuditActorView {
  id: string | null;
  name: string | null;
  /** The role held IN THIS COMPANY at the time. Null when there was none. */
  role: CompanyRole | null;
  type: AuditActorType;
}

/**
 * One audit record on the wire.
 *
 * ==================== WHAT IS DELIBERATELY ABSENT ====================
 * The Mongoose document is never returned. This is a hand-written projection,
 * field by field, for the same reason `toAuthUser` is: a field added to the
 * schema later stays invisible to clients until somebody lists it here, on
 * purpose.
 *
 * `company` is absent too. Every record on a response is, by construction, from
 * the company in the request's own context — echoing it back would add a field
 * a client could be tempted to branch on, and the answer is always "the company
 * you asked as".
 * =====================================================================
 */
export interface AuditLogView {
  id: string;
  action: AuditAction;
  summary: string;
  actor: AuditActorView;
  targetType: AuditTargetType;
  targetId: string | null;
  /**
   * The id of the request that caused this, for correlating with API logs.
   *
   * Published rather than hidden: it is not a secret, it identifies nothing on
   * its own, and it is the entire point of recording it — an investigator reads
   * it off this screen and greps for it.
   */
  requestId: string | null;
  metadata: Record<string, unknown> | null;
  /** UTC, ISO-8601. The client renders it in the device's timezone. */
  createdAt: string;
}

export function toAuditLogView(document: AuditLogDocument): AuditLogView {
  return {
    id: document._id.toString(),
    action: document.action,
    summary: document.summary,
    actor: {
      id: document.actor === null ? null : document.actor.toString(),
      name: document.actorName ?? null,
      role: document.actorRole ?? null,
      type: document.actorType,
    },
    targetType: document.targetType,
    targetId: document.targetId === null ? null : document.targetId.toString(),
    requestId: document.requestId ?? null,
    /*
     * Passed through as stored. Safe BECAUSE of where it was sanitised: the
     * write path drops forbidden keys, rejects nested objects and bounds every
     * value, so what is on the document is already what may be published. A
     * second filter here would be a second policy, free to disagree with the
     * first about what is allowed.
     */
    metadata: document.metadata ?? null,
    createdAt: document.createdAt.toISOString(),
  };
}
