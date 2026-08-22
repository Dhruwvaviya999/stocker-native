/**
 * How an article is counted.
 *
 * Deliberately a small closed list rather than a free-text field: Phase 5's
 * stock movements are expressed in these units, and "pcs" / "Pcs" / "pieces"
 * arriving as three different strings would make quantities incomparable.
 *
 * PAIR is present because footwear is the first target — a pair of shoes is one
 * sellable thing, not two — but the list is deliberately not footwear-only.
 *
 * Values are part of the public wire contract. Never rename a member; only add.
 */
export enum ProductUnit {
  PIECE = 'PIECE',
  PAIR = 'PAIR',
  SET = 'SET',
  PACK = 'PACK',
  BOX = 'BOX',
  DOZEN = 'DOZEN',
  KILOGRAM = 'KILOGRAM',
  GRAM = 'GRAM',
  LITRE = 'LITRE',
  MILLILITRE = 'MILLILITRE',
  METRE = 'METRE',
}

/** The unit a product gets when none is chosen — the one that fits most things. */
export const DEFAULT_PRODUCT_UNIT: ProductUnit = ProductUnit.PIECE;
