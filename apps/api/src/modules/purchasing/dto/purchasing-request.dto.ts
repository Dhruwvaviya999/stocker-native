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

import { PurchaseOrderStatus } from '../enums/purchase-order-status.enum';
import {
  MAX_ORDER_ITEMS,
  MAX_ORDER_QUANTITY,
  PO_NOTES_MAX_LENGTH,
  PO_SUPPLIER_REFERENCE_MAX_LENGTH,
} from '../schemas/purchase-order.schema';
import { RECEIPT_NOTES_MAX_LENGTH } from '../schemas/purchase-receipt.schema';
import { PURCHASE_RETURN_REASON_MAX_LENGTH } from '../schemas/purchase-return.schema';
import {
  MAX_SUPPLIER_CONTACTS,
  SUPPLIER_ADDRESS_MAX_LENGTH,
  SUPPLIER_DESIGNATION_MAX_LENGTH,
  SUPPLIER_EMAIL_MAX_LENGTH,
  SUPPLIER_NAME_MAX_LENGTH,
  SUPPLIER_NOTES_MAX_LENGTH,
  SUPPLIER_PERSON_MAX_LENGTH,
  SUPPLIER_PHONE_MAX_LENGTH,
} from '../schemas/supplier.schema';
import { BooleanQueryParam } from '@/common';

const MIN_NAME_LENGTH = 2;
const MAX_SEARCH_LENGTH = 120;

const IDEMPOTENCY_KEY_MESSAGE =
  'Idempotency key must be 8 to 128 characters of letters, digits, hyphens or underscores.';

/**
 * Phone numbers vary too much to enumerate, so this only rejects input that is
 * clearly not one — letters, and anything long enough to be a paragraph.
 * Digits, spaces, `+`, `-`, `(`, `)` and `.` all pass.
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

/** An optional free-text note, normalised so `""` becomes absent. */
function OptionalNote(maxLength: number): PropertyDecorator {
  return function apply(target: object, key: string | symbol): void {
    IsOptional()(target, key);
    Transform(optionalText)(target, key);
    IsString()(target, key);
    MaxLength(maxLength)(target, key);
  };
}

/** Integer paise, within the application-wide price bounds. */
function PricePaise(): PropertyDecorator {
  return function apply(target: object, key: string | symbol): void {
    Type(() => Number)(target, key);
    IsInt()(target, key);
    Min(MIN_PRICE_PAISE)(target, key);
    Max(MAX_PRICE_PAISE)(target, key);
  };
}

/* -------------------------------------------------------------------------- */
/* Suppliers                                                                  */
/* -------------------------------------------------------------------------- */

export class SupplierContactDto {
  @Transform(trimmed)
  @IsString()
  @IsNotEmpty()
  @MaxLength(SUPPLIER_PERSON_MAX_LENGTH)
  name: string;

  @IsOptional()
  @Transform(optionalText)
  @IsString()
  @MaxLength(SUPPLIER_PHONE_MAX_LENGTH)
  @Matches(PHONE_PATTERN, { message: 'phone must contain only digits and phone punctuation' })
  phone?: string;

  @IsOptional()
  @Transform(optionalText)
  @IsEmail({}, { message: 'contact email must be a valid email address' })
  @MaxLength(SUPPLIER_EMAIL_MAX_LENGTH)
  email?: string;

  @OptionalNote(SUPPLIER_DESIGNATION_MAX_LENGTH)
  designation?: string;
}

export class CreateSupplierDto {
  @Transform(trimmed)
  @IsString()
  @IsNotEmpty()
  @MinLength(MIN_NAME_LENGTH)
  @MaxLength(SUPPLIER_NAME_MAX_LENGTH)
  name: string;

  @OptionalNote(SUPPLIER_PERSON_MAX_LENGTH)
  contactPerson?: string;

  @IsOptional()
  @Transform(optionalText)
  @IsString()
  @MaxLength(SUPPLIER_PHONE_MAX_LENGTH)
  @Matches(PHONE_PATTERN, { message: 'phone must contain only digits and phone punctuation' })
  phone?: string;

  @IsOptional()
  @Transform(optionalText)
  @IsEmail({}, { message: 'email must be a valid email address' })
  @MaxLength(SUPPLIER_EMAIL_MAX_LENGTH)
  email?: string;

  @OptionalNote(SUPPLIER_ADDRESS_MAX_LENGTH)
  address?: string;

  @OptionalNote(SUPPLIER_NOTES_MAX_LENGTH)
  notes?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_SUPPLIER_CONTACTS)
  @ValidateNested({ each: true })
  @Type(() => SupplierContactDto)
  contacts?: SupplierContactDto[];
}

/**
 * Every field optional, and `isActive` deliberately ABSENT.
 *
 * Status is changed through `PATCH /suppliers/:id/status` or `DELETE`, so that
 * deactivating a supplier is always a deliberate act rather than something that
 * can ride along in an edit that was meant to fix a phone number.
 */
export class UpdateSupplierDto {
  @IsOptional()
  @Transform(trimmed)
  @IsString()
  @IsNotEmpty()
  @MinLength(MIN_NAME_LENGTH)
  @MaxLength(SUPPLIER_NAME_MAX_LENGTH)
  name?: string;

  @OptionalNote(SUPPLIER_PERSON_MAX_LENGTH)
  contactPerson?: string;

  @IsOptional()
  @Transform(optionalText)
  @IsString()
  @MaxLength(SUPPLIER_PHONE_MAX_LENGTH)
  @Matches(PHONE_PATTERN, { message: 'phone must contain only digits and phone punctuation' })
  phone?: string;

  @IsOptional()
  @Transform(optionalText)
  @IsEmail({}, { message: 'email must be a valid email address' })
  @MaxLength(SUPPLIER_EMAIL_MAX_LENGTH)
  email?: string;

  @OptionalNote(SUPPLIER_ADDRESS_MAX_LENGTH)
  address?: string;

  @OptionalNote(SUPPLIER_NOTES_MAX_LENGTH)
  notes?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_SUPPLIER_CONTACTS)
  @ValidateNested({ each: true })
  @Type(() => SupplierContactDto)
  contacts?: SupplierContactDto[];
}

export class SetStatusDto {
  @IsBoolean()
  isActive: boolean;
}

export enum SupplierSort {
  NAME_ASC = 'name_asc',
  NAME_DESC = 'name_desc',
  NEWEST = 'newest',
  OLDEST = 'oldest',
}

export class SupplierQueryDto extends PageQueryDto {
  @IsOptional()
  @Transform(optionalText)
  @IsString()
  @MaxLength(MAX_SEARCH_LENGTH)
  search?: string;

  @BooleanQueryParam()
  isActive?: boolean;

  @IsOptional()
  @IsEnum(SupplierSort)
  sort?: SupplierSort;
}

/* -------------------------------------------------------------------------- */
/* Purchase orders                                                            */
/* -------------------------------------------------------------------------- */

export class PurchaseOrderItemDto {
  /**
   * The VARIANT, not a SKU or an article number. Phase 4 made variants their own
   * collection so there would be one stable handle; a SKU is editable and would
   * silently start meaning something else.
   */
  @IsMongoId()
  variant: string;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_ORDER_QUANTITY)
  orderedQuantity: number;

  /** Integer paise. Never rupees — see `common/money.ts`. */
  @PricePaise()
  unitPurchasePricePaise: number;
}

export class CreatePurchaseOrderDto {
  @IsMongoId()
  supplier: string;

  /**
   * At least one line. A purchase order for nothing is not a document anybody
   * wants, and rejecting it here means the submit path never has to wonder.
   */
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_ORDER_ITEMS)
  @ValidateNested({ each: true })
  @Type(() => PurchaseOrderItemDto)
  items: PurchaseOrderItemDto[];

  /** ISO-8601. The service rejects an implausible date; see `assertOrderDate`. */
  @IsOptional()
  @IsISO8601()
  orderDate?: string;

  @IsOptional()
  @IsISO8601()
  expectedDate?: string;

  @OptionalNote(PO_SUPPLIER_REFERENCE_MAX_LENGTH)
  supplierReference?: string;

  @OptionalNote(PO_NOTES_MAX_LENGTH)
  notes?: string;
}

/**
 * A draft edit. Every field optional; `status` deliberately ABSENT.
 *
 * There is no way to write a status here and there must never be — section 11.
 * Status changes only through `/submit`, `/cancel` and `/receive`, which is what
 * makes it evidence rather than a claim.
 *
 * `items` replaces the whole list when supplied. A draft is small and entirely
 * the author's own; per-line patch verbs would be a lot of surface for an object
 * that has not been agreed with anybody yet.
 */
export class UpdatePurchaseOrderDto {
  @IsOptional()
  @IsMongoId()
  supplier?: string;

  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_ORDER_ITEMS)
  @ValidateNested({ each: true })
  @Type(() => PurchaseOrderItemDto)
  items?: PurchaseOrderItemDto[];

  @IsOptional()
  @IsISO8601()
  orderDate?: string;

  @IsOptional()
  @IsISO8601()
  expectedDate?: string;

  @OptionalNote(PO_SUPPLIER_REFERENCE_MAX_LENGTH)
  supplierReference?: string;

  @OptionalNote(PO_NOTES_MAX_LENGTH)
  notes?: string;
}

export enum PurchaseOrderSort {
  NEWEST = 'newest',
  OLDEST = 'oldest',
  ORDER_DATE_DESC = 'order_date_desc',
  ORDER_DATE_ASC = 'order_date_asc',
  EXPECTED_DATE_ASC = 'expected_date_asc',
  STATUS = 'status',
}

export class PurchaseOrderQueryDto extends PageQueryDto {
  /**
   * Matched against the order number, the supplier reference, and the SUPPLIER
   * NAME — the three things somebody actually has to hand. The supplier name
   * lives on another collection, so the service resolves it to ids first; see
   * `PurchaseOrdersService.list`.
   */
  @IsOptional()
  @Transform(optionalText)
  @IsString()
  @MaxLength(MAX_SEARCH_LENGTH)
  search?: string;

  @IsOptional()
  @IsEnum(PurchaseOrderStatus)
  status?: PurchaseOrderStatus;

  @IsOptional()
  @IsMongoId()
  supplier?: string;

  /** Inclusive bounds on `orderDate`. The service rejects an inverted range. */
  @IsOptional()
  @IsISO8601()
  from?: string;

  @IsOptional()
  @IsISO8601()
  to?: string;

  @IsOptional()
  @IsEnum(PurchaseOrderSort)
  sort?: PurchaseOrderSort;
}

/* -------------------------------------------------------------------------- */
/* Receiving                                                                  */
/* -------------------------------------------------------------------------- */

/**
 * One line of a delivery.
 *
 * NOTE WHAT IS ABSENT: no variant, and no price. Both are already settled by the
 * order line this points at, and accepting them from the client would let a
 * caller receive one product against another's line, or rewrite the agreed cost
 * at the moment stock enters the ledger. The server reads both from the stored
 * order.
 */
export class ReceiveLineDto {
  /** The `_id` of a line on the purchase order being received against. */
  @IsMongoId()
  purchaseOrderItem: string;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_ORDER_QUANTITY)
  quantity: number;
}

export class ReceivePurchaseOrderDto {
  /**
   * ONE LOCATION FOR THE WHOLE RECEIPT. A delivery split between the shop and
   * the godown is two receipts — which keeps every resulting movement's
   * destination unambiguous and avoids a per-line allocation UI.
   */
  @IsEnum(InventoryLocation)
  location: InventoryLocation;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_ORDER_ITEMS)
  @ValidateNested({ each: true })
  @Type(() => ReceiveLineDto)
  lines: ReceiveLineDto[];

  /**
   * REQUIRED, exactly as for a stock movement.
   *
   * Receiving is the highest-risk operation in this module: it moves real stock
   * and it is performed on a phone that may retry on a timeout, on backgrounding,
   * or because somebody tapped twice. Without a key each retry is another
   * delivery. Making it optional would mean the safe path is the one you have to
   * remember.
   */
  @Transform(trimmed)
  @IsString()
  @IsNotEmpty()
  @MinLength(IDEMPOTENCY_KEY_MIN_LENGTH)
  @MaxLength(IDEMPOTENCY_KEY_MAX_LENGTH)
  @Matches(IDEMPOTENCY_KEY_PATTERN, { message: IDEMPOTENCY_KEY_MESSAGE })
  idempotencyKey: string;

  @OptionalNote(RECEIPT_NOTES_MAX_LENGTH)
  notes?: string;
}

export class ReceiptQueryDto extends PageQueryDto {}

/* -------------------------------------------------------------------------- */
/* Purchase returns                                                           */
/* -------------------------------------------------------------------------- */

/**
 * Sending received goods back to the supplier.
 *
 * Same line shape as a receipt and for the same reason: no variant and no
 * price, both are read from the order line. Each quantity is capped at what
 * that line has received and not yet returned.
 */
export class ReturnPurchaseOrderDto {
  /** Where the goods leave from. Stock there must cover every line. */
  @IsEnum(InventoryLocation)
  location: InventoryLocation;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_ORDER_ITEMS)
  @ValidateNested({ each: true })
  @Type(() => ReceiveLineDto)
  lines: ReceiveLineDto[];

  @Transform(trimmed)
  @IsString()
  @IsNotEmpty()
  @MinLength(IDEMPOTENCY_KEY_MIN_LENGTH)
  @MaxLength(IDEMPOTENCY_KEY_MAX_LENGTH)
  @Matches(IDEMPOTENCY_KEY_PATTERN, { message: IDEMPOTENCY_KEY_MESSAGE })
  idempotencyKey: string;

  /** Why the goods are going back (damaged, wrong size...). Optional. */
  @OptionalNote(PURCHASE_RETURN_REASON_MAX_LENGTH)
  reason?: string;
}

export class PurchaseReturnQueryDto extends PageQueryDto {}
