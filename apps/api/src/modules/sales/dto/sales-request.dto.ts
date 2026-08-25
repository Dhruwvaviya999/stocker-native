import { Transform, Type, type TransformFnParams } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsEmail,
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
  ValidateNested,
} from 'class-validator';

import { PageQueryDto } from '@/common/dto/pagination-query.dto';
import { MAX_PRICE_PAISE, MIN_PRICE_PAISE } from '@/common/money';
import { InventoryLocation } from '@/modules/inventory/enums/inventory-location.enum';
import {
  IDEMPOTENCY_KEY_MAX_LENGTH,
  IDEMPOTENCY_KEY_MIN_LENGTH,
  IDEMPOTENCY_KEY_PATTERN,
} from '@/modules/inventory/schemas/inventory-movement.schema';

import { SaleStatus } from '../enums/sale-status.enum';
import {
  CUSTOMER_ADDRESS_MAX_LENGTH,
  CUSTOMER_EMAIL_MAX_LENGTH,
  CUSTOMER_NAME_MAX_LENGTH,
  CUSTOMER_NOTES_MAX_LENGTH,
  CUSTOMER_PHONE_MAX_LENGTH,
} from '../schemas/customer.schema';
import {
  MAX_SALE_ITEMS,
  MAX_SALE_QUANTITY,
  SALE_EVENT_NOTES_MAX_LENGTH,
  SALE_NOTES_MAX_LENGTH,
} from '../schemas/sale.schema';

const MIN_NAME_LENGTH = 2;
const MAX_SEARCH_LENGTH = 120;

const IDEMPOTENCY_KEY_MESSAGE =
  'Idempotency key must be 8 to 128 characters of letters, digits, hyphens or underscores.';

/**
 * Phone numbers vary too much to enumerate, so this only rejects input that is
 * clearly not one. Digits, spaces, `+`, `-`, `(`, `)` and `.` all pass.
 */
const PHONE_PATTERN = /^[0-9+\-().\s]+$/;

function trimmed({ value }: TransformFnParams): unknown {
  return typeof value === 'string' ? value.trim() : value;
}

function optionalText({ value }: TransformFnParams): unknown {
  if (typeof value !== 'string') return value;
  const trimmedValue = value.trim();
  return trimmedValue === '' ? undefined : trimmedValue;
}

function booleanFromQuery({ value }: TransformFnParams): unknown {
  if (typeof value === 'boolean') return value;
  if (value === 'true') return true;
  if (value === 'false') return false;
  return value;
}

/**
 * `@Type(() => String)` first — the global ValidationPipe runs with
 * `enableImplicitConversion: true`, which truthy-casts `'false'` to `true` for a
 * Boolean-typed property before any `@Transform` sees it. Phase 4 shipped that
 * bug once; this is the fix, reused verbatim.
 */
function BooleanQueryParam(): PropertyDecorator {
  return function apply(target: object, key: string | symbol): void {
    IsOptional()(target, key);
    Type(() => String)(target, key);
    Transform(booleanFromQuery)(target, key);
    IsBoolean()(target, key);
  };
}

/** An optional free-text note, normalised so `""` becomes absent. */
function OptionalNote(maxLength: number): PropertyDecorator {
  return function apply(target: object, key: string | symbol): void {
    IsOptional()(target, key);
    Transform(optionalText)(target, key);
    IsString()(target, key);
    MaxLength(maxLength)(target, key);
  };
}

/* -------------------------------------------------------------------------- */
/* Customers                                                                  */
/* -------------------------------------------------------------------------- */

export class CreateCustomerDto {
  @Transform(trimmed)
  @IsString()
  @IsNotEmpty()
  @MinLength(MIN_NAME_LENGTH)
  @MaxLength(CUSTOMER_NAME_MAX_LENGTH)
  name: string;

  @IsOptional()
  @Transform(optionalText)
  @IsString()
  @MaxLength(CUSTOMER_PHONE_MAX_LENGTH)
  @Matches(PHONE_PATTERN, { message: 'phone must contain only digits and phone punctuation' })
  phone?: string;

  @IsOptional()
  @Transform(optionalText)
  @IsEmail({}, { message: 'email must be a valid email address' })
  @MaxLength(CUSTOMER_EMAIL_MAX_LENGTH)
  email?: string;

  @OptionalNote(CUSTOMER_ADDRESS_MAX_LENGTH)
  address?: string;

  @OptionalNote(CUSTOMER_NOTES_MAX_LENGTH)
  notes?: string;
}

/**
 * Every field optional, and `isActive` deliberately ABSENT.
 *
 * Status changes through `PATCH /customers/:id/status` or `DELETE`, so
 * deactivating somebody is always a deliberate act rather than something that
 * rides along in an edit meant to fix a phone number.
 */
export class UpdateCustomerDto {
  @IsOptional()
  @Transform(trimmed)
  @IsString()
  @IsNotEmpty()
  @MinLength(MIN_NAME_LENGTH)
  @MaxLength(CUSTOMER_NAME_MAX_LENGTH)
  name?: string;

  @IsOptional()
  @Transform(optionalText)
  @IsString()
  @MaxLength(CUSTOMER_PHONE_MAX_LENGTH)
  @Matches(PHONE_PATTERN, { message: 'phone must contain only digits and phone punctuation' })
  phone?: string;

  @IsOptional()
  @Transform(optionalText)
  @IsEmail({}, { message: 'email must be a valid email address' })
  @MaxLength(CUSTOMER_EMAIL_MAX_LENGTH)
  email?: string;

  @OptionalNote(CUSTOMER_ADDRESS_MAX_LENGTH)
  address?: string;

  @OptionalNote(CUSTOMER_NOTES_MAX_LENGTH)
  notes?: string;
}

export class SetStatusDto {
  @IsBoolean()
  isActive: boolean;
}

export enum CustomerSort {
  NAME_ASC = 'name_asc',
  NAME_DESC = 'name_desc',
  NEWEST = 'newest',
  OLDEST = 'oldest',
}

export class CustomerQueryDto extends PageQueryDto {
  /** Matched against name, phone and email — the three things somebody has. */
  @IsOptional()
  @Transform(optionalText)
  @IsString()
  @MaxLength(MAX_SEARCH_LENGTH)
  search?: string;

  @BooleanQueryParam()
  isActive?: boolean;

  @IsOptional()
  @IsEnum(CustomerSort)
  sort?: CustomerSort;
}

/* -------------------------------------------------------------------------- */
/* Sales                                                                      */
/* -------------------------------------------------------------------------- */

export class SaleItemDto {
  /**
   * The VARIANT, not a SKU or size/colour. Phase 4 made variants their own
   * collection so there would be one stable handle.
   */
  @IsMongoId()
  variant: string;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_SALE_QUANTITY)
  quantity: number;

  /** Integer paise. Never rupees — see `common/money.ts`. */
  @Type(() => Number)
  @IsInt()
  @Min(MIN_PRICE_PAISE)
  @Max(MAX_PRICE_PAISE)
  unitSellingPricePaise: number;
}

export class CreateSaleDto {
  /**
   * OPTIONAL. Absent means a walk-in sale, which is a real and common case
   * rather than missing data — see `Sale.customer`.
   */
  @IsOptional()
  @IsMongoId()
  customer?: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_SALE_ITEMS)
  @ValidateNested({ each: true })
  @Type(() => SaleItemDto)
  items: SaleItemDto[];

  /** ISO-8601. The service rejects an implausible date; see `resolveOrderDate`. */
  @IsOptional()
  @IsISO8601()
  orderDate?: string;

  @OptionalNote(SALE_NOTES_MAX_LENGTH)
  notes?: string;
}

/**
 * A draft edit. Every field optional; `status` deliberately ABSENT.
 *
 * There is no way to write a status here and there must never be. Status changes
 * only through `/confirm`, `/cancel`, `/fulfill` and `/return`, which is what
 * makes it evidence rather than a claim.
 *
 * `items` replaces the whole list when supplied. A draft is small and entirely
 * the author's own; per-line patch verbs would be a lot of surface for something
 * nobody has agreed to yet.
 */
export class UpdateSaleDto {
  /**
   * Sending `null` clears the customer, turning the sale into a walk-in. That
   * needs to be expressible, and an absent field cannot mean it — absent means
   * "leave alone".
   */
  @IsOptional()
  @IsMongoId()
  customer?: string | null;

  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_SALE_ITEMS)
  @ValidateNested({ each: true })
  @Type(() => SaleItemDto)
  items?: SaleItemDto[];

  @IsOptional()
  @IsISO8601()
  orderDate?: string;

  @OptionalNote(SALE_NOTES_MAX_LENGTH)
  notes?: string;
}

export enum SaleSort {
  NEWEST = 'newest',
  OLDEST = 'oldest',
  ORDER_DATE_DESC = 'order_date_desc',
  ORDER_DATE_ASC = 'order_date_asc',
  STATUS = 'status',
  SUBTOTAL_DESC = 'subtotal_desc',
  SUBTOTAL_ASC = 'subtotal_asc',
}

export class SaleQueryDto extends PageQueryDto {
  /**
   * Matched against the sale number, and against the CUSTOMER's name and phone.
   * The customer lives on another collection, so the service resolves it to ids
   * first; see `SalesService.list`.
   */
  @IsOptional()
  @Transform(optionalText)
  @IsString()
  @MaxLength(MAX_SEARCH_LENGTH)
  search?: string;

  @IsOptional()
  @IsEnum(SaleStatus)
  status?: SaleStatus;

  @IsOptional()
  @IsMongoId()
  customer?: string;

  /** Inclusive bounds on `orderDate`. The service rejects an inverted range. */
  @IsOptional()
  @IsISO8601()
  from?: string;

  @IsOptional()
  @IsISO8601()
  to?: string;

  @IsOptional()
  @IsEnum(SaleSort)
  sort?: SaleSort;
}

/* -------------------------------------------------------------------------- */
/* Stock events                                                               */
/* -------------------------------------------------------------------------- */

/**
 * Fulfilling a sale, or returning one.
 *
 * NOTE WHAT IS ABSENT: no items, and no quantities. Phase 7 fulfils and returns
 * a sale WHOLE — what is being moved is already settled by the sale's own lines,
 * and accepting a subset here would be partial fulfilment by the back door,
 * without any of the accounting that would need.
 */
export class SaleStockEventDto {
  /**
   * ONE LOCATION FOR THE WHOLE SALE. Splitting a sale across the shop and the
   * godown is a multi-shipment feature, which Phase 7 deliberately does not have.
   */
  @IsEnum(InventoryLocation)
  location: InventoryLocation;

  /**
   * REQUIRED, exactly as for a stock movement.
   *
   * Fulfilment moves real stock and is performed on a phone that may retry on a
   * timeout, on backgrounding, or because somebody tapped twice. Without a key
   * each retry is another stock issue. Optional would mean the safe path is the
   * one you have to remember.
   */
  @Transform(trimmed)
  @IsString()
  @IsNotEmpty()
  @MinLength(IDEMPOTENCY_KEY_MIN_LENGTH)
  @MaxLength(IDEMPOTENCY_KEY_MAX_LENGTH)
  @Matches(IDEMPOTENCY_KEY_PATTERN, { message: IDEMPOTENCY_KEY_MESSAGE })
  idempotencyKey: string;

  @OptionalNote(SALE_EVENT_NOTES_MAX_LENGTH)
  notes?: string;
}

export class CustomerSalesQueryDto extends PageQueryDto {}
