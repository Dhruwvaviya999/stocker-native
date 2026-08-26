import { apiGet, type RequestOptions } from '@/lib/api';

import { barcodeLookupSchema, type BarcodeLookup } from './types';

/**
 * Transport for barcode lookup — no state, no camera, no navigation.
 *
 * ONE FUNCTION, and it is a read. The scanner mutates nothing: everything it
 * can lead to (stock in, stock out, a sale line) goes through the endpoint that
 * already owns that operation. There is deliberately no `scanAndStockIn` here.
 *
 * The active company travels as `X-Company-Id`, attached centrally by the axios
 * interceptor, and the server verifies membership independently — so this takes
 * no company id and could not send the wrong one.
 */
const PRODUCTS_BASE = '/api/v1/products';

/**
 * Resolves a barcode to one variant and its product, within the active company.
 *
 * `encodeURIComponent` is not optional. The value comes from a camera pointed
 * at whatever was in front of it, and an unescaped `/`, `?` or `#` would change
 * which route was called rather than being rejected as a bad barcode. The
 * server validates the segment independently; this is about the request going
 * where it was meant to go in the first place.
 */
export async function fetchVariantByBarcode(barcode: string, options?: RequestOptions): Promise<BarcodeLookup> {
  const payload: unknown = await apiGet(
    `${PRODUCTS_BASE}/barcode/${encodeURIComponent(barcode)}`,
    options,
  );
  return barcodeLookupSchema.parse(payload);
}
