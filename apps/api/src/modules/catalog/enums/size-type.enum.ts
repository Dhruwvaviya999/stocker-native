/**
 * Which size run a footwear variant belongs to.
 *
 * The same printed size means different things in the two runs — a "9" in the
 * kids' (SMALL) range is not a "9" in the adult (BIG) range — so size alone does
 * not identify a variant. `size + color + sizeType` does, and that triple is
 * unique per product (see the index on ProductVariant).
 */
export enum SizeType {
  BIG = 'BIG',
  SMALL = 'SMALL',
}

export const DEFAULT_SIZE_TYPE: SizeType = SizeType.BIG;

export const SIZE_TYPES: readonly SizeType[] = [SizeType.BIG, SizeType.SMALL];
