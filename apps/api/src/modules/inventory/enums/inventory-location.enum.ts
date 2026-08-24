/**
 * Where stock physically sits.
 *
 * AN ENUM, NOT A COLLECTION — a deliberate choice, and here is the reasoning so
 * a later phase can revisit it knowingly.
 *
 * A `locations` collection would buy naming, addresses, and per-location
 * settings. Phase 5 needs none of those: the requirement is two fixed places, a
 * shop floor and a store room, and the only question ever asked of a location is
 * "which one?". A collection would add a lookup, a tenant-scoped uniqueness
 * rule, and a foreign key to every inventory row and every movement, in exchange
 * for nothing this phase uses.
 *
 * ADDING A LOCATION is a one-line change here, with NO data migration: inventory
 * rows are created on demand by the first stock movement into a place, so a new
 * member simply has no rows until something is put there. That is what makes the
 * enum safe to start with rather than a corner to be painted into.
 *
 * WHEN TO PROMOTE IT TO A COLLECTION: when locations become per-company (one
 * shop has three store rooms and another has none), or when a location needs
 * attributes of its own. At that point the migration is mechanical — the stored
 * values become slugs of the new documents — because every reference is already
 * a single scalar field.
 *
 * Values are part of the public wire contract. Never rename a member; only add.
 */
export enum InventoryLocation {
  /** The sales floor. Stock here is available to customers. */
  SHOP = 'SHOP',
  /** The store room or warehouse. Stock here is held back. */
  GODOWN = 'GODOWN',
}

export const INVENTORY_LOCATIONS: readonly InventoryLocation[] = [
  InventoryLocation.SHOP,
  InventoryLocation.GODOWN,
];

/** Human labels, for seed output and server-side messages. */
export const INVENTORY_LOCATION_LABEL: Readonly<Record<InventoryLocation, string>> = {
  [InventoryLocation.SHOP]: 'Shop',
  [InventoryLocation.GODOWN]: 'Godown',
};
