import { Transform, Type, type TransformFnParams } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsIn,
  IsInt,
  IsISO8601,
  IsMongoId,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';

import { PageQueryDto } from '@/common/dto/pagination-query.dto';
import { SizeType } from '@/modules/catalog/enums/size-type.enum';

import { InventoryLocation } from '../enums/inventory-location.enum';
import { ATTENTION_STATES, StockState } from '../enums/stock-state.enum';
import { MovementReferenceType, MovementType } from '../enums/movement-type.enum';
import {
  IDEMPOTENCY_KEY_MAX_LENGTH,
  IDEMPOTENCY_KEY_MIN_LENGTH,
  IDEMPOTENCY_KEY_PATTERN,
  MOVEMENT_REASON_MAX_LENGTH,
} from '../schemas/inventory-movement.schema';
import { MAX_INVENTORY_QUANTITY } from '../schemas/inventory.schema';
import { MAX_TRANSFER_LINES } from '../schemas/stock-transfer.schema';
import { MAX_REORDER_VALUE } from '../stock-state';

const MAX_SEARCH_LENGTH = 120;

const IDEMPOTENCY_KEY_MESSAGE =
  'Idempotency key must be 8 to 128 characters of letters, digits, hyphens or underscores.';

/**
 * Rejects keys in a namespace the SERVER mints.
 *
 * Server-minted keys land in the same `(company, idempotencyKey, type)` space as
 * the keys clients post here, and they share movement types too — a receipt
 * writes PURCHASE, a sale fulfilment writes SALE, a sale return writes RETURN.
 * Without this guard a caller could send a key shaped like one of those and
 * either collide with a real document's movement or occupy a key a future one
 * needs.
 *
 *   rcpt_  purchase receipts   (Phase 6)
 *   sof_   sale fulfilments    (Phase 7)
 *   sor_   sale returns        (Phase 7)
 *   trf_   multi-line transfer legs
 *   opn_   opening-stock lines after the first
 *
 * Expressed as a NEGATIVE lookahead so the validator passes everything except
 * the reserved shapes, and listed explicitly rather than as a general rule, so
 * adding a namespace is a visible edit here.
 */
const RESERVED_KEY_PREFIX_PATTERN = /^(?!rcpt_|sof_|sor_|trf_|opn_)/i;

const RESERVED_KEY_MESSAGE =
  'Idempotency keys beginning with "rcpt_", "sof_", "sor_", "trf_" or "opn_" are reserved ' +
  'for purchase receipts, sales, transfers and opening stock. Use a different key.';

function trimmed({ value }: TransformFnParams): unknown {
  return typeof value === 'string' ? value.trim() : value;
}

function optionalText({ value }: TransformFnParams): unknown {
  // An explicit null means "no text", exactly like leaving the field out.
  // Passed through, `@IsOptional` would wave it past `@IsString`, and it would
  // be stored and published as `"reason": null` — a value no client expects.
  if (value === null) return undefined;
  if (typeof value !== 'string') return value;
  const trimmedValue = value.trim();
  return trimmedValue === '' ? undefined : trimmedValue;
}

/**
 * One spelling for an ObjectId's hex, which is case-insensitive: `ABC…` and
 * `abc…` name the same document. Non-strings pass through for the validator.
 */
function lowerCased({ value }: TransformFnParams): unknown {
  return typeof value === 'string' ? value.toLowerCase() : value;
}

/* -------------------------------------------------------------------------- */
/* Shared pieces                                                              */
/* -------------------------------------------------------------------------- */

/**
 * The fields every stock mutation carries.
 *
 * NOTE WHAT IS ABSENT: no `company`, and no `performedBy`. The company comes
 * from the verified CompanyContext and the actor from the authenticated request,
 * so neither is expressible in a payload. A client cannot book stock into
 * another tenant or attribute a movement to somebody else, because there is no
 * field with which to say it.
 *
 * `quantity` is deliberately not here — stock-in and transfer take a positive
 * count while an adjustment takes a target, and folding them together would
 * mean one field with two meanings.
 */
/**
 * The client's idempotency key, validated identically wherever one is accepted.
 * See `StockOperationDto.idempotencyKey` for why it is required.
 */
function IdempotencyKeyField(): PropertyDecorator {
  return function apply(target: object, key: string | symbol): void {
    Transform(trimmed)(target, key);
    IsString()(target, key);
    IsNotEmpty()(target, key);
    MinLength(IDEMPOTENCY_KEY_MIN_LENGTH)(target, key);
    MaxLength(IDEMPOTENCY_KEY_MAX_LENGTH)(target, key);
    Matches(IDEMPOTENCY_KEY_PATTERN, { message: IDEMPOTENCY_KEY_MESSAGE })(target, key);
    Matches(RESERVED_KEY_PREFIX_PATTERN, { message: RESERVED_KEY_MESSAGE })(target, key);
  };
}

export abstract class StockOperationDto {
  /**
   * The variant being moved. Re-read scoped to the caller's company before
   * anything is written, so an id from another tenant is simply not found.
   */
  @IsMongoId()
  variant: string;

  /**
   * The caller's own key for this operation, used to make a retry harmless.
   *
   * REQUIRED, not optional. A mobile client retries on timeouts, on backgrounding,
   * and when a user taps twice — and without a key each retry is another stock
   * movement. Making it optional would mean the safe path is the one you have to
   * remember, which is how stock ends up counted twice.
   *
   * Long enough to hold a ULID or a UUID, and pattern-checked so it can be part
   * of an index key without escaping.
   */
  @IdempotencyKeyField()
  idempotencyKey: string;
}

/**
 * Free text kept in the ledger — why this happened, in a person's words.
 *
 * Declared per DTO rather than inherited: an adjustment needs it REQUIRED, and
 * TypeScript will not let a subclass redeclare a decorated property (the
 * subclass's decorators would silently replace the base's). A bundle keeps the
 * rule in one place without inheritance.
 */
function OptionalReason(): PropertyDecorator {
  return function apply(target: object, key: string | symbol): void {
    IsOptional()(target, key);
    Transform(optionalText)(target, key);
    IsString()(target, key);
    MaxLength(MOVEMENT_REASON_MAX_LENGTH)(target, key);
  };
}

/**
 * A positive whole number of units.
 *
 * A bundle so stock-in, stock-out, transfer and return all enforce exactly the
 * same rule and cannot drift apart. `@Type(() => Number)` makes `"5"` a number;
 * `@IsInt` then rejects `5.5`, `NaN` and `Infinity`, none of which is a count of
 * physical things.
 */
function PositiveQuantity(): PropertyDecorator {
  return function apply(target: object, key: string | symbol): void {
    Type(() => Number)(target, key);
    IsInt()(target, key);
    // 1, not 0: a movement of nothing is not an event worth recording, and
    // silently accepting it would put meaningless rows in the ledger.
    Min(1)(target, key);
    Max(MAX_INVENTORY_QUANTITY)(target, key);
  };
}

/* -------------------------------------------------------------------------- */
/* Mutations                                                                  */
/* -------------------------------------------------------------------------- */

export class StockInDto extends StockOperationDto {
  @IsEnum(InventoryLocation)
  location: InventoryLocation;

  @PositiveQuantity()
  quantity: number;

  @OptionalReason()
  reason?: string;
}

export class StockOutDto extends StockOperationDto {
  @IsEnum(InventoryLocation)
  location: InventoryLocation;

  @PositiveQuantity()
  quantity: number;

  @OptionalReason()
  reason?: string;
}

export class StockReturnDto extends StockOperationDto {
  @IsEnum(InventoryLocation)
  location: InventoryLocation;

  @PositiveQuantity()
  quantity: number;

  @OptionalReason()
  reason?: string;
}

/**
 * A correction to match a physical count.
 *
 * TAKES A TARGET, NOT A DELTA. "The shelf holds 17" is a statement a person can
 * verify by looking; "subtract 3" is arithmetic they have already done in their
 * head, against a number that may have moved since they read it. The server
 * computes the delta from the count and the quantity it finds, so a sale landing
 * between reading the screen and pressing confirm cannot turn a correct count
 * into a wrong adjustment.
 *
 * `reason` is REQUIRED here alone. Every other operation is self-explanatory
 * from its type; an adjustment overwrites the recorded quantity with a human's
 * word, and an audit that cannot ask why is not an audit.
 */
export class StockAdjustmentDto extends StockOperationDto {
  @IsEnum(InventoryLocation)
  location: InventoryLocation;

  /** The counted quantity. Zero is legitimate — the shelf can be empty. */
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(MAX_INVENTORY_QUANTITY)
  physicalQuantity: number;

  /**
   * The quantity the client BELIEVED was current when the count was taken.
   *
   * Optional, and when supplied it is a compare-and-set guard: if the real
   * quantity has moved on, the adjustment is refused rather than applied over
   * somebody else's change. The mobile client always sends it, because it has
   * just displayed the figure to the person doing the counting.
   */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(MAX_INVENTORY_QUANTITY)
  expectedQuantity?: number;

  @Transform(trimmed)
  @IsString()
  @IsNotEmpty()
  @MaxLength(MOVEMENT_REASON_MAX_LENGTH)
  reason: string;
}

export class StockTransferDto extends StockOperationDto {
  @IsEnum(InventoryLocation)
  fromLocation: InventoryLocation;

  /**
   * Must differ from `fromLocation`. Checked in the service rather than by a
   * decorator, because a cross-field rule expressed as a validation error would
   * read as "toLocation is invalid" when the real problem is the pair.
   */
  @IsEnum(InventoryLocation)
  toLocation: InventoryLocation;

  @PositiveQuantity()
  quantity: number;

  @OptionalReason()
  reason?: string;
}

export class StockTransferLineDto {
  /**
   * Re-read scoped to the caller's company, like every other variant id.
   *
   * Lower-cased first, so the "each variant once" check and the fingerprint
   * see one spelling: the same id sent once in each letter case would
   * otherwise pass as two lines and move that variant twice.
   */
  @Transform(lowerCased)
  @IsMongoId()
  variant: string;

  @PositiveQuantity()
  quantity: number;
}

/**
 * Several variants moved between the same two locations as ONE transfer, under
 * one number: `POST /inventory/transfers/batch`. All lines land or none do.
 * Each variant may appear once — two lines for one variant is a typing slip,
 * not a request.
 */
export class StockTransferBatchDto {
  @IsEnum(InventoryLocation)
  fromLocation: InventoryLocation;

  /** Must differ from `fromLocation`; checked in the service, as for one line. */
  @IsEnum(InventoryLocation)
  toLocation: InventoryLocation;

  @IsArray()
  @ArrayMinSize(1, { message: 'Add at least one item to transfer.' })
  @ArrayMaxSize(MAX_TRANSFER_LINES, {
    message: `A transfer can hold at most ${String(MAX_TRANSFER_LINES)} items.`,
  })
  @ValidateNested({ each: true })
  @Type(() => StockTransferLineDto)
  lines: StockTransferLineDto[];

  @OptionalReason()
  reason?: string;

  @IdempotencyKeyField()
  idempotencyKey: string;
}

/** The reason every opening-stock movement carries, with the note after it. */
export const OPENING_STOCK_REASON = 'Opening stock';

/** What is left of the movement's reason after `"Opening stock: "`. */
export const OPENING_STOCK_NOTE_MAX_LENGTH =
  MOVEMENT_REASON_MAX_LENGTH - `${OPENING_STOCK_REASON}: `.length;

/** Two locations for every size and colour of a large article, with room to spare. */
export const MAX_OPENING_STOCK_LINES = 200;

export class OpeningStockLineDto {
  /** Lower-cased, so one variant spelled in two cases is caught as a duplicate. */
  @Transform(lowerCased)
  @IsMongoId()
  variant: string;

  @IsEnum(InventoryLocation)
  location: InventoryLocation;

  /** What was counted on the shelf. A blank field in the app is simply not sent. */
  @PositiveQuantity()
  quantity: number;
}

/**
 * Stock that was already on the shelves before the business started using the
 * app: `POST /inventory/opening-stock`.
 *
 * Every line is a position that has never existed; a position with any history
 * is refused, because "opening" stock on top of real movements would count the
 * same pairs twice. Recorded as ADJUSTMENT movements (a count, not a purchase),
 * so purchase reports do not take old stock for new buying. All lines land or
 * none do, and each (variant, location) may appear once.
 */
export class OpeningStockDto {
  @IsArray()
  @ArrayMinSize(1, { message: 'Enter a quantity for at least one item.' })
  @ArrayMaxSize(MAX_OPENING_STOCK_LINES, {
    message: `Opening stock can hold at most ${String(MAX_OPENING_STOCK_LINES)} lines at a time.`,
  })
  @ValidateNested({ each: true })
  @Type(() => OpeningStockLineDto)
  lines: OpeningStockLineDto[];

  /** Free text, kept after "Opening stock: " on every line's movement. */
  @IsOptional()
  @Transform(optionalText)
  @IsString()
  @MaxLength(OPENING_STOCK_NOTE_MAX_LENGTH)
  note?: string;

  @IdempotencyKeyField()
  idempotencyKey: string;
}

/* -------------------------------------------------------------------------- */
/* Queries                                                                    */
/* -------------------------------------------------------------------------- */

/** How the inventory list may be sorted. A closed set, resolved by allowlist. */
export enum InventorySort {
  RECENT = 'recent',
  OLDEST = 'oldest',
  QUANTITY_ASC = 'quantity_asc',
  QUANTITY_DESC = 'quantity_desc',
}

/**
 * Stock state as a QUERY FILTER.
 *
 * Deliberately NOT the same type as {@link StockState}, the value persisted on
 * the position, even though three of the four members map straight onto it.
 * They answer different questions: the stored state is what a position IS, this
 * is what a caller is ASKING FOR — and callers ask for things the stored enum
 * has no member for, like "anything that needs attention" or the pre-Phase-12
 * "anything with stock in it".
 *
 * `in_stock` and `out` keep the values they had before reorder points existed,
 * so a client written against the earlier API keeps working unchanged.
 */
export enum StockStateFilter {
  /** quantity > 0, regardless of any reorder policy. */
  IN_STOCK = 'in_stock',
  /** Persisted state LOW: at or below the reorder point, but not empty. */
  LOW = 'low',
  /** Persisted state OUT_OF_STOCK: empty. */
  OUT_OF_STOCK = 'out',
  /** LOW or OUT_OF_STOCK — the low-stock screen's default. */
  ATTENTION = 'attention',
}

export class InventoryQueryDto extends PageQueryDto {
  /**
   * Matched against the CATALOG — article number, article name, variant SKU and
   * barcode — never against inventory itself, which holds no text. Resolved to
   * variant ids first; see InventoryQueryService.
   */
  @IsOptional()
  @Transform(optionalText)
  @IsString()
  @MaxLength(MAX_SEARCH_LENGTH)
  search?: string;

  @IsOptional()
  @IsEnum(InventoryLocation)
  location?: InventoryLocation;

  @IsOptional()
  @IsMongoId()
  variant?: string;

  @IsOptional()
  @IsMongoId()
  product?: string;

  @IsOptional()
  @IsMongoId()
  brand?: string;

  @IsOptional()
  @IsMongoId()
  category?: string;

  @IsOptional()
  @IsEnum(StockStateFilter)
  stockState?: StockStateFilter;

  /** Only variants of this size type (BIG or SMALL). */
  @IsOptional()
  @IsEnum(SizeType)
  sizeType?: SizeType;

  @IsOptional()
  @IsEnum(InventorySort)
  sort?: InventorySort;
}

/**
 * The low-stock screen's query.
 *
 * Shares everything with {@link InventoryQueryDto} except the state parameter,
 * which is narrowed to the two states that mean "attention" and defaults to
 * both. A caller CANNOT widen it back to `in_stock` — that is what the ordinary
 * inventory list is for, and a "low stock" endpoint that can be asked for
 * healthy stock is an endpoint whose name lies.
 */
export class LowStockQueryDto extends InventoryQueryDto {
  @IsOptional()
  @IsIn(ATTENTION_STATES, {
    message: `state must be one of: ${ATTENTION_STATES.join(', ')}.`,
  })
  state?: StockState;
}

/**
 * Setting the reorder policy on ONE position.
 *
 * ==================== ABSENT IS NOT THE SAME AS NULL ====================
 * Every field is optional, and `null` is a meaningful value rather than a
 * synonym for "not supplied":
 *
 *   field omitted     leave the current setting alone
 *   field = null      clear the setting (no threshold, no alerts from it)
 *   field = number    set it
 *
 * PATCH semantics demand the first two be distinguishable, and the service
 * relies on it: `{ reorderTarget: null }` must clear a target without touching
 * the point, which an "omitted means null" reading would make impossible.
 * `@IsOptional()` skips validation for BOTH undefined and null, which is
 * exactly the behaviour that lets a null through to be interpreted.
 * =======================================================================
 */
export class ReorderSettingsDto {
  /**
   * At or below this, the position is LOW. Zero is legal and means "only tell
   * me when it is actually empty" — different from null, which also silences
   * the LOW state but reads as "no policy set" rather than a deliberate choice.
   */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(MAX_REORDER_VALUE)
  reorderPoint?: number | null;

  /**
   * What a replenishment should bring the position back up to. Only used to
   * SUGGEST a quantity — nothing in the system orders anything (section 117).
   *
   * The `target >= point` rule is checked in the service rather than here: it
   * is a comparison against the STORED value when only one of the two is being
   * changed, which a DTO cannot see.
   */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(MAX_REORDER_VALUE)
  reorderTarget?: number | null;

  /**
   * Mutes alerts for this position without discarding its thresholds.
   *
   * The state is still calculated and still shown on screen; only the
   * notification is suppressed. Section 12's "temporarily disable" for a line
   * that is being discontinued, or one whose supplier is on holiday, without
   * losing the numbers somebody worked out.
   */
  @IsOptional()
  @IsBoolean()
  isReorderEnabled?: boolean;
}

export enum MovementSort {
  NEWEST = 'newest',
  OLDEST = 'oldest',
}

export class MovementQueryDto extends PageQueryDto {
  @IsOptional()
  @IsMongoId()
  variant?: string;

  @IsOptional()
  @IsMongoId()
  product?: string;

  @IsOptional()
  @IsEnum(InventoryLocation)
  location?: InventoryLocation;

  @IsOptional()
  @IsEnum(MovementType)
  type?: MovementType;

  @IsOptional()
  @IsMongoId()
  performedBy?: string;

  @IsOptional()
  @IsEnum(MovementReferenceType)
  referenceType?: MovementReferenceType;

  /**
   * Inclusive date bounds, ISO-8601. Parsed by the service, which rejects an
   * inverted range — an empty result would look like "nothing happened" rather
   * than "you asked for a window that runs backwards".
   */
  @IsOptional()
  @IsISO8601()
  from?: string;

  @IsOptional()
  @IsISO8601()
  to?: string;

  @IsOptional()
  @IsEnum(MovementSort)
  sort?: MovementSort;
}

/** `GET /inventory/transfers`: newest first, optionally for one variant. */
export class TransferQueryDto extends PageQueryDto {
  @IsOptional()
  @IsMongoId()
  variant?: string;
}
