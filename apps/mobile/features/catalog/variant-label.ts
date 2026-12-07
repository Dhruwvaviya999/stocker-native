import { z } from 'zod';

/**
 * Variant identity helpers shared by every feature that shows or edits a
 * variant. A LEAF module (zod only) so inventory, purchasing, sales, scanner and
 * reports can import it directly without pulling in catalog screens.
 *
 * A footwear variant is identified by size + colour + size type
 * ("9 · Black · BIG"), unique per product on the server.
 */

export const SIZE_TYPES = ['BIG', 'SMALL'] as const;

export const sizeTypeSchema = z.enum(SIZE_TYPES);

export type SizeType = z.infer<typeof sizeTypeSchema>;

export const DEFAULT_SIZE_TYPE: SizeType = 'BIG';

export const SIZE_TYPE_LABEL: Readonly<Record<SizeType, string>> = {
  BIG: 'BIG',
  SMALL: 'SMALL',
};

/**
 * Mirrors the server: trimmed, inner whitespace collapsed, uppercase.
 * `"uk  9 "` -> `"UK 9"`.
 */
export function normalizeVariantSize(value: string): string {
  return value.trim().replace(/\s+/g, ' ').toUpperCase();
}

/**
 * Mirrors the server: trimmed, inner whitespace collapsed, Title Case after a
 * space, slash or hyphen. `"black "` -> `"Black"`, `"off-white"` ->
 * `"Off-White"`, `"navy/white"` -> `"Navy/White"`.
 */
export function normalizeVariantColor(value: string): string {
  return value
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase()
    .replace(/(^|[\s/-])(\p{L})/gu, (_match, lead: string, letter: string) => lead + letter.toUpperCase());
}

export interface VariantAttributes {
  size?: string | undefined;
  color?: string | undefined;
  sizeType?: SizeType | undefined;
}

/**
 * The one way a variant is named on screen: `"9 · Black · BIG"`.
 *
 * Missing parts are skipped (a legacy variant may have no size or colour). The
 * size type is shown alongside a size or colour, so BIG and SMALL of the same
 * size and colour never look identical — but a legacy variant with neither is
 * not labelled with a lone "BIG". Returns `''` when there is nothing to show;
 * callers fall back to the article name or SKU.
 */
export function formatVariantLabel(variant: VariantAttributes): string {
  const attributes = [variant.size, variant.color].filter(
    (part): part is string => typeof part === 'string' && part.trim() !== '',
  );
  if (attributes.length === 0) return '';
  return variant.sizeType === undefined
    ? attributes.join(' · ')
    : [...attributes, variant.sizeType].join(' · ');
}

const SIZE_TYPE_ORDER = { SMALL: 0, BIG: 1 } as const;

function compareText(a: string | undefined, b: string | undefined): number {
  return (a ?? '').localeCompare(b ?? '', 'en', { numeric: true, sensitivity: 'base' });
}

/** Colour, then size type, then size, so a size run reads 6, 7, 8 and not 10, 6, 7. */
export function compareVariants(a: VariantAttributes, b: VariantAttributes): number {
  return (
    compareText(a.color, b.color) ||
    (a.sizeType === undefined ? 1 : SIZE_TYPE_ORDER[a.sizeType]) -
      (b.sizeType === undefined ? 1 : SIZE_TYPE_ORDER[b.sizeType]) ||
    compareText(a.size, b.size)
  );
}
