/**
 * The audit feature's public surface.
 *
 * Screens import from here, never from the files inside — the same barrel
 * convention every other feature follows, so a refactor inside the folder does
 * not ripple into `app/`.
 */

export { fetchAuditLog, fetchAuditLogs } from './api';
export type { AuditPageQuery, Page } from './api';

export {
  auditActionLabel,
  auditActorLabel,
  auditActorRoleLabel,
  auditDetailRows,
  auditIcon,
  auditTone,
  formatAuditTime,
  formatAuditTimestamp,
} from './audit-display';
export type { AuditDetailRow, AuditTone } from './audit-display';

export { groupAuditLogs } from './audit-grouping';
export type { AuditSection } from './audit-grouping';

export { AuditRow } from './audit-row';
export type { AuditRowProps } from './audit-row';

export { auditRangeStart, useAuditList, useAuditLog } from './use-audit';
export type { AuditListResult } from './use-audit';

export {
  AUDIT_ACTION_LABEL,
  AUDIT_ACTION_OPTIONS,
  AUDIT_RANGE_LABEL,
  AUDIT_RANGES,
  AUDIT_TARGET_LABEL,
  AUDIT_TARGET_OPTIONS,
  auditActionSchema,
  auditActorSchema,
  auditActorTypeSchema,
  auditLogSchema,
  auditTargetTypeSchema,
  countActiveAuditFilters,
  EMPTY_AUDIT_FILTERS,
} from './types';
export type {
  AuditAction,
  AuditActor,
  AuditActorType,
  AuditFilters,
  AuditLog,
  AuditRange,
  AuditTargetType,
} from './types';
