import { z } from 'zod';

import { sizeTypeSchema } from '@/features/catalog/variant-label';

import { productUnitSchema } from '@/features/catalog/types';
import { formatVariantLabel } from '@/features/catalog/variant-label';

/**
 * Wire and domain shapes for barcode scanning.
 *
 * NOTHING HERE IMPORTS `expo-camera`. That is the point of the file: the camera
 * is one implementation of "something produced a code", and the rest of the app
 * depends on {@link NormalizedBarcode} rather than on a vendor's event type. A
 * manually typed barcode and a camera detection arrive at the lookup as the
 * same value, and a test can produce one without a camera.
 *
 * @see features/scanner/camera.tsx for the boundary that adapts expo-camera to
 *      these types, and only there.
 */

/* -------------------------------------------------------------------------- */
/* Symbologies                                                                */
/* -------------------------------------------------------------------------- */

/**
 * The barcode formats the scanner is configured to read.
 *
 * A CLOSED LIST, not "everything the camera supports". Two reasons, and the
 * second is the important one:
 *
 *   1. Every enabled format is work the decoder does on every frame. Seven
 *      retail symbologies decode faster than thirteen.
 *   2. QR, Aztec, PDF417 and DataMatrix are deliberately ABSENT. They carry
 *      arbitrary payloads — a URL, a vCard, a command — and a product scanner
 *      that accepted them would be a scanner that could be handed a payload it
 *      was never designed to interpret. This application scans the code printed
 *      on a box; it has no QR workflow, and enabling QR "just in case" is how
 *      one arrives by accident.
 *
 * The strings match `expo-camera`'s `BarcodeType` exactly. They are checked
 * against it at the camera boundary, so a typo is a compile error rather than a
 * format that silently never matches.
 */
export const PRODUCT_BARCODE_FORMATS = [
  'ean13',
  'ean8',
  'upc_a',
  'upc_e',
  'code128',
  'code39',
  'itf14',
] as const;

export type ProductBarcodeFormat = (typeof PRODUCT_BARCODE_FORMATS)[number];

/** Human labels, for the "what can I scan?" hint and for diagnostics. */
export const BARCODE_FORMAT_LABEL: Readonly<Record<ProductBarcodeFormat, string>> = {
  ean13: 'EAN-13',
  ean8: 'EAN-8',
  upc_a: 'UPC-A',
  upc_e: 'UPC-E',
  code128: 'Code 128',
  code39: 'Code 39',
  itf14: 'ITF-14',
};

/* -------------------------------------------------------------------------- */
/* The normalised detection                                                   */
/* -------------------------------------------------------------------------- */

/**
 * One detection, stripped of everything camera-specific.
 *
 * `value` is the ONLY field the lookup uses. `format` and `at` exist for the
 * scan gate and for what the screen says out loud — never for resolution, which
 * would make the same printed code resolve differently depending on which
 * symbology the decoder happened to report it as.
 */
export interface NormalizedBarcode {
  /** The code exactly as printed. Never re-encoded, never numeric. */
  value: string;
  /** The reported symbology, or `null` when the source did not say (manual entry). */
  format: string | null;
  /** Milliseconds since epoch, from the caller's clock. Injectable, so it is testable. */
  at: number;
}

/* -------------------------------------------------------------------------- */
/* Scan context                                                               */
/* -------------------------------------------------------------------------- */

/**
 * Why the scanner was opened, and therefore what happens to the result.
 *
 * ONE SCANNER, several handlers. The camera, the frame, the permission dance,
 * the debounce and the lookup are identical in every context; only the last
 * step differs. Three separate scanner implementations would be three places
 * for the debounce to be subtly wrong.
 */
export const SCAN_CONTEXTS = ['inventory', 'sale', 'purchase', 'lookup'] as const;

export type ScanContext = (typeof SCAN_CONTEXTS)[number];

export function isScanContext(value: string | undefined): value is ScanContext {
  return value !== undefined && (SCAN_CONTEXTS as readonly string[]).includes(value);
}

/** What the header says, per context. */
export const SCAN_CONTEXT_TITLE: Readonly<Record<ScanContext, string>> = {
  inventory: 'Scan stock',
  sale: 'Scan to sell',
  purchase: 'Scan to order',
  lookup: 'Scan barcode',
};

/** The one-line instruction under the frame, per context. */
export const SCAN_CONTEXT_HINT: Readonly<Record<ScanContext, string>> = {
  inventory: 'Align the barcode inside the frame to find its stock.',
  sale: 'Align the barcode inside the frame. Scan again to add another.',
  purchase: 'Align the barcode inside the frame to add it to the order.',
  lookup: 'Align the barcode inside the frame to open the product.',
};

/* -------------------------------------------------------------------------- */
/* Lookup wire shapes                                                         */
/* -------------------------------------------------------------------------- */

/**
 * `GET /api/v1/products/barcode/:barcode`, as it arrives after the envelope has
 * been unwrapped.
 *
 * Parsed rather than asserted, like every other payload in the app — the
 * network is where TypeScript's guarantees stop.
 *
 * `barcode` is REQUIRED here, unlike on the catalog's `ProductVariant`: a
 * variant reached BY its barcode has one by construction, and an optional field
 * would invite a fallback branch that can never run.
 */
export const barcodeVariantSchema = z.object({
  id: z.string().min(1),
  sku: z.string(),
  barcode: z.string().min(1),
  size: z.string().optional(),
  color: z.string().optional(),
  sizeType: sizeTypeSchema,
  effectiveSellingPricePaise: z.number().int().nonnegative(),
  effectivePurchasePricePaise: z.number().int().nonnegative(),
  isActive: z.boolean(),
});

export const barcodeProductSchema = z.object({
  id: z.string().min(1),
  articleNo: z.string(),
  articleName: z.string(),
  unit: productUnitSchema,
  primaryImage: z
    .object({
      url: z.string(),
      alt: z.string().optional(),
      width: z.number().optional(),
      height: z.number().optional(),
    })
    .nullable(),
  isActive: z.boolean(),
});

export const barcodeLookupSchema = z.object({
  variant: barcodeVariantSchema,
  product: barcodeProductSchema,
});

export type BarcodeVariant = z.infer<typeof barcodeVariantSchema>;
export type BarcodeProduct = z.infer<typeof barcodeProductSchema>;
export type BarcodeLookup = z.infer<typeof barcodeLookupSchema>;

/* -------------------------------------------------------------------------- */
/* The typed scan result                                                      */
/* -------------------------------------------------------------------------- */

/**
 * What a completed scan hands to a business screen.
 *
 * EXPLICIT AND SMALL, on purpose. A scanner that handed a screen an arbitrary
 * navigation object, or the raw camera event, would make every consumer depend
 * on the camera. What travels is the code that was read, the context it was
 * read in, and the two ids that identify what it resolved to — everything else
 * is fetched authoritatively by whoever needs it.
 */
export interface BarcodeScanResult {
  barcode: string;
  context: ScanContext;
  variantId: string;
  productId: string;
  /** The resolved catalog record, so the result sheet does not refetch it. */
  lookup: BarcodeLookup;
}

/** Builds the typed result from a lookup. The only place the two are joined. */
export function toScanResult(
  barcode: string,
  context: ScanContext,
  lookup: BarcodeLookup,
): BarcodeScanResult {
  return {
    barcode,
    context,
    variantId: lookup.variant.id,
    productId: lookup.product.id,
    lookup,
  };
}

/**
 * Whether the scanned item may take an operational action at all.
 *
 * A variant is operable only when BOTH it and its product are active. The
 * server enforces this independently — this exists so the screen does not offer
 * a button whose only outcome is a refusal.
 */
export function isOperable(lookup: BarcodeLookup): boolean {
  return lookup.variant.isActive && lookup.product.isActive;
}

/** "Nike Air Max · 9 · Black · BIG" — the one label used wherever a scan is named. */
export function describeScan(lookup: BarcodeLookup): string {
  const attributes = formatVariantLabel(lookup.variant);
  return attributes === ''
    ? lookup.product.articleName
    : `${lookup.product.articleName} · ${attributes}`;
}
