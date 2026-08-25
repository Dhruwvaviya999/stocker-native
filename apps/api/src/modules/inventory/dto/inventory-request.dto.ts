import { Transform, Type, type TransformFnParams } from 'class-transformer';
import {
  IsEnum,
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
} from 'class-validator';

import { PageQueryDto } from '@/common/dto/pagination-query.dto';

import { InventoryLocation } from '../enums/inventory-location.enum';
import { MovementReferenceType, MovementType } from '../enums/movement-type.enum';
import {
  IDEMPOTENCY_KEY_MAX_LENGTH,
  IDEMPOTENCY_KEY_MIN_LENGTH,
  IDEMPOTENCY_KEY_PATTERN,
  MOVEMENT_REASON_MAX_LENGTH,
} from '../schemas/inventory-movement.schema';
import { MAX_INVENTORY_QUANTITY } from '../schemas/inventory.schema';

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
 *
 * Expressed as a NEGATIVE lookahead so the validator passes everything except
 * the reserved shapes, and listed explicitly rather than as a general rule, so
 * adding a namespace is a visible edit here.
 */
const RESERVED_KEY_PREFIX_PATTERN = /^(?!rcpt_|sof_|sor_)/i;

const RESERVED_KEY_MESSAGE =
  'Idempotency keys beginning with "rcpt_", "sof_" or "sor_" are reserved for ' +
  'purchase receipts and sales. Use a different key.';

function trimmed({ value }: TransformFnParams): unknown {
  return typeof value === 'string' ? value.trim() : value;
}

function optionalText({ value }: TransformFnParams): unknown {
  if (typeof value !== 'string') return value;
  const trimmedValue = value.trim();
  return trimmedValue === '' ? undefined : trimmedValue;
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
  @Transform(trimmed)
  @IsString()
  @IsNotEmpty()
  @MinLength(IDEMPOTENCY_KEY_MIN_LENGTH)
  @MaxLength(IDEMPOTENCY_KEY_MAX_LENGTH)
  @Matches(IDEMPOTENCY_KEY_PATTERN, { message: IDEMPOTENCY_KEY_MESSAGE })
  @Matches(RESERVED_KEY_PREFIX_PATTERN, {
    message: RESERVED_KEY_MESSAGE,
  })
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
 * Stock state as a NAMED set rather than a boolean or a raw number comparison.
 *
 * `?stockState=out` says what it means, and it leaves room for a `low` member to
 * appear when thresholds arrive without changing the shape of the parameter.
 */
export enum StockState {
  IN_STOCK = 'in_stock',
  OUT_OF_STOCK = 'out',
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
  @IsEnum(StockState)
  stockState?: StockState;

  @IsOptional()
  @IsEnum(InventorySort)
  sort?: InventorySort;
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
