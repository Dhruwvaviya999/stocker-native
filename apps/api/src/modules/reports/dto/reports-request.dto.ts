import { Transform, Type, type TransformFnParams } from 'class-transformer';
import { IsEnum, IsISO8601, IsInt, IsOptional, Max, Min } from 'class-validator';

import { PageQueryDto } from '@/common/dto/pagination-query.dto';

import { RangePreset, ReportBucket } from '../report-period';

/**
 * Inbound shapes for the reporting API.
 *
 * EVERY VALUE HERE ENDS UP INSIDE A MONGODB AGGREGATION STAGE, which makes this
 * file a security boundary rather than a convenience. The rule throughout: a
 * client may choose from a fixed set, never supply a value.
 *
 * So there is no `sort` string, no `groupBy` field path and no `filter` object
 * anywhere below. A grouping is an ENUM, and the service maps that enum to an
 * expression it owns; a sort is an ENUM, and the service maps it to a
 * specification it owns. A request that says `sortBy=unitsSold` selects one of
 * three pre-written pipelines. A request that says `sortBy={"$where":"..."}`
 * fails `@IsEnum` and never reaches the database.
 *
 * That is deliberately stricter than validating the string and interpolating it.
 * Validation can be got subtly wrong; a lookup in a table this file owns cannot
 * express anything the table does not contain.
 */

const MAX_TZ_OFFSET_MINUTES = 840;
const MIN_TZ_OFFSET_MINUTES = -720;

/** Rankings are a top-N list, not a paginated one. Ten fits a phone screen. */
export const DEFAULT_RANKING_LIMIT = 10;
export const MAX_RANKING_LIMIT = 50;

/** Recent activity is a feed, and a feed is bounded. */
export const DEFAULT_ACTIVITY_LIMIT = 20;
export const MAX_ACTIVITY_LIMIT = 50;

function toInt({ value }: TransformFnParams): unknown {
  if (typeof value === 'number') return value;
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  if (trimmed === '') return undefined;
  // `Number` rather than `parseInt`: "12abc" must FAIL rather than becoming 12,
  // and parseInt would happily accept it.
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : value;
}

/** An optional whole-number query parameter, bounded on both sides. */
function IntQueryParam(min: number, max: number): PropertyDecorator {
  return function apply(target: object, key: string | symbol): void {
    IsOptional()(target, key);
    Transform(toInt)(target, key);
    IsInt()(target, key);
    Min(min)(target, key);
    Max(max)(target, key);
  };
}

/**
 * The period every report is asked for.
 *
 * THREE WAYS TO SAY THE SAME THING, in a fixed precedence the service applies:
 *
 *   from + to      explicit UTC instants, half-open `[from, to)`
 *   preset         resolved server-side against `tzOffsetMinutes`
 *   neither        LAST_30_DAYS
 *
 * Explicit instants win, because they are unambiguous and because that is what
 * the mobile app sends: it knows the device's calendar and computes the two
 * boundaries itself, so a phone in Mumbai and a phone in London both ask for
 * exactly the range their operator meant.
 *
 * `preset` exists so the API is usable without a client that does date
 * arithmetic — a support engineer with curl, a script, a future integration —
 * and because a preset resolved on the server is a preset with tests around it.
 */
export class ReportPeriodQueryDto {
  /**
   * ISO-8601. INCLUSIVE lower bound.
   *
   * Sent as an instant (`2026-08-25T18:30:00.000Z`), not a date. A bare
   * `2026-08-25` would have to be interpreted in some timezone, and the whole
   * point of this contract is that the server never guesses which.
   */
  @IsOptional()
  @IsISO8601()
  from?: string;

  /** ISO-8601. EXCLUSIVE upper bound — see `report-period.ts`. */
  @IsOptional()
  @IsISO8601()
  to?: string;

  @IsOptional()
  @IsEnum(RangePreset)
  preset?: RangePreset;

  /**
   * Minutes to ADD to UTC for local wall-clock time. IST is `+330`.
   *
   * OPPOSITE IN SIGN to JavaScript's `getTimezoneOffset()`, which returns -330
   * for IST. The mobile client negates; `report-period.spec` pins the
   * convention on this side.
   *
   * Used for two things: resolving a preset's calendar boundaries, and aligning
   * trend buckets to local midnight. It does not move any stored timestamp.
   */
  @IntQueryParam(MIN_TZ_OFFSET_MINUTES, MAX_TZ_OFFSET_MINUTES)
  tzOffsetMinutes?: number;
}

/**
 * Takes no parameters, and says so loudly.
 *
 * An EMPTY class on purpose. The global pipe runs with
 * `forbidNonWhitelisted: true`, so declaring this on a handler turns any query
 * parameter at all into a 400 — which is exactly what the current-stock report
 * needs. The `inventory` collection holds no history, so `?from=...&to=...`
 * cannot be honoured; accepting it and quietly ignoring it would hand back
 * today's shelves while the caller believed they had asked for last Tuesday's.
 *
 * Refusing is the kinder failure: it is visible, it is immediate, and it says
 * the report is not what they thought it was.
 */
export class NoPeriodQueryDto {}

export class TrendQueryDto extends ReportPeriodQueryDto {
  /**
   * Optional. Omitted, the service picks the bucket that suits the span, and
   * says which one it used in the response.
   *
   * A request too fine to render is COARSENED rather than refused — see
   * `resolveBucket`.
   */
  @IsOptional()
  @IsEnum(ReportBucket)
  bucket?: ReportBucket;
}

/* -------------------------------------------------------------------------- */
/* Rankings                                                                   */
/* -------------------------------------------------------------------------- */

/**
 * Whether a ranking counts articles or the individual sizes and colours.
 *
 * Both are genuinely useful and they answer different questions. "Which article
 * sells?" is a buying decision; "which size sells?" is a restocking decision.
 */
export enum TopProductsGroupBy {
  PRODUCT = 'product',
  VARIANT = 'variant',
}

/** The allowlist of ranking orders. Not a field name — a choice. */
export enum TopProductsSort {
  UNITS = 'units',
  SUBTOTAL = 'subtotal',
}

export class TopProductsQueryDto extends ReportPeriodQueryDto {
  @IsOptional()
  @IsEnum(TopProductsGroupBy)
  groupBy?: TopProductsGroupBy;

  @IsOptional()
  @IsEnum(TopProductsSort)
  sortBy?: TopProductsSort;

  @IntQueryParam(1, MAX_RANKING_LIMIT)
  limit?: number;
}

export enum TopCustomersSort {
  ORDERS = 'orders',
  SUBTOTAL = 'subtotal',
  UNITS = 'units',
}

export class TopCustomersQueryDto extends ReportPeriodQueryDto {
  @IsOptional()
  @IsEnum(TopCustomersSort)
  sortBy?: TopCustomersSort;

  @IntQueryParam(1, MAX_RANKING_LIMIT)
  limit?: number;
}

/* -------------------------------------------------------------------------- */
/* Activity                                                                   */
/* -------------------------------------------------------------------------- */

/**
 * What kinds of event the feed may show.
 *
 * An allowlist for the same reason everything else here is one, and a useful
 * filter in its own right: "show me only what moved stock" is a real question.
 */
export enum ActivityKind {
  SALE = 'SALE',
  PURCHASE = 'PURCHASE',
  INVENTORY = 'INVENTORY',
}

export class ActivityQueryDto extends PageQueryDto {
  @IsOptional()
  @IsISO8601()
  from?: string;

  @IsOptional()
  @IsISO8601()
  to?: string;

  @IsOptional()
  @IsEnum(RangePreset)
  preset?: RangePreset;

  @IntQueryParam(MIN_TZ_OFFSET_MINUTES, MAX_TZ_OFFSET_MINUTES)
  tzOffsetMinutes?: number;

  /**
   * One kind, or all of them when omitted.
   *
   * Deliberately NOT an array. An array query parameter has three encodings and
   * no agreement on which, and a feed filtered to two of three kinds is not a
   * question anybody asks. One value or none keeps the contract unambiguous.
   */
  @IsOptional()
  @IsEnum(ActivityKind)
  kind?: ActivityKind;

  /**
   * Overrides `PageQueryDto.limit` with a tighter cap.
   *
   * A feed of fifty entries is already more than anybody scrolls; the shared
   * hundred would triple the work of the merge in `ActivityService` for nothing.
   */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_ACTIVITY_LIMIT)
  override limit: number = DEFAULT_ACTIVITY_LIMIT;
}
