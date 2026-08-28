import { Transform, type TransformFnParams } from 'class-transformer';
import { IsEnum, IsISO8601, IsMongoId, IsOptional, IsString, MaxLength } from 'class-validator';

import { PageQueryDto } from '@/common';

import { AuditAction } from '../enums/audit-action.enum';
import { AuditTargetType } from '../enums/audit-target.enum';

/**
 * Longest search term accepted.
 *
 * Short on purpose. The term becomes an escaped substring pattern, and a very
 * long one buys nobody anything while making the regex work harder on every
 * document it touches. Sixty characters is a whole sentence of a summary.
 */
export const AUDIT_SEARCH_MAX_LENGTH = 60;

/**
 * Trims, and turns an empty string into "absent".
 *
 * `?search=` is a caller who cleared the box, not one asking for the documents
 * whose summary contains nothing. Without this the service would build a
 * pattern that matches everything, which is the same result by accident and the
 * wrong one by intent.
 */
function optionalText({ value }: TransformFnParams): unknown {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
}

/**
 * The audit feed's query.
 *
 * ==================== WHAT IS NOT HERE ====================
 * There is no `filter`, no `where`, no `sort` string and no field selector.
 * Every parameter below is a closed enum, a validated id, an ISO date or a
 * length-capped string, and the service assembles the MongoDB filter field by
 * field from them.
 *
 * That is the whole defence against operator injection: a value arriving as
 * `{"$ne": null}` never reaches a filter, because nothing here is spread into
 * one. `class-validator` rejects the wrong TYPE outright — `action` must be one
 * of the enum's strings, so an object fails validation before any code sees it.
 * ==========================================================
 */
export class AuditQueryDto extends PageQueryDto {
  /** One action. A closed vocabulary — see {@link AuditAction}. */
  @IsOptional()
  @IsEnum(AuditAction)
  action?: AuditAction;

  /** One kind of target. Broader than an action; see {@link AuditTargetType}. */
  @IsOptional()
  @IsEnum(AuditTargetType)
  targetType?: AuditTargetType;

  /** One person, by user id. Matched against the recorded actor. */
  @IsOptional()
  @IsMongoId()
  actor?: string;

  /**
   * Inclusive bounds, ISO-8601, always UTC on the wire.
   *
   * The client sends instants it computed from the device's timezone; the API
   * has no opinion about where the reader is standing. An inverted range is
   * refused rather than returning nothing — an empty page reads as "nothing
   * happened", which is a different and wrong answer.
   */
  @IsOptional()
  @IsISO8601()
  from?: string;

  @IsOptional()
  @IsISO8601()
  to?: string;

  /**
   * A substring of the SUMMARY. Nothing else.
   *
   * Not metadata — searching arbitrary structured values would mean matching
   * fields that were stored to be read deliberately, not scanned. Not the
   * request id: correlation runs from an audit record out to the logs, and a
   * filter on it would need an index for a query no screen offers.
   *
   * Escaped before it reaches the database. See `containsIgnoreCase`.
   */
  @IsOptional()
  @Transform(optionalText)
  @IsString()
  @MaxLength(AUDIT_SEARCH_MAX_LENGTH)
  search?: string;
}
