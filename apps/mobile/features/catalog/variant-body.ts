import type { SizeType } from './variant-label';

/** Prices are INTEGER PAISE. See `./money.ts`. */
export interface VariantInput {
  sku?: string;
  barcode?: string;
  size?: string;
  color?: string;
  sizeType?: SizeType;
  sellingPriceOverridePaise?: number;
  purchasePriceOverridePaise?: number;
  isActive?: boolean;
}

/**
 * The exact variant body sent to the server, field by field.
 *
 * Built explicitly rather than forwarding the caller's object: the API rejects
 * unknown properties, and a form draft carries client-only fields (the saved
 * variant's `id`, a list `key`) that must never reach the wire.
 */
export function toVariantBody(input: VariantInput): VariantInput {
  const body: VariantInput = {};
  if (input.sku !== undefined) body.sku = input.sku;
  if (input.barcode !== undefined) body.barcode = input.barcode;
  if (input.size !== undefined) body.size = input.size;
  if (input.color !== undefined) body.color = input.color;
  if (input.sizeType !== undefined) body.sizeType = input.sizeType;
  if (input.sellingPriceOverridePaise !== undefined) {
    body.sellingPriceOverridePaise = input.sellingPriceOverridePaise;
  }
  if (input.purchasePriceOverridePaise !== undefined) {
    body.purchasePriceOverridePaise = input.purchasePriceOverridePaise;
  }
  if (input.isActive !== undefined) body.isActive = input.isActive;
  return body;
}
