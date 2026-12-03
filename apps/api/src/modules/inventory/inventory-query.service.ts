import { HttpStatus, Injectable } from '@nestjs/common';
import { SizeType } from '@/modules/catalog/enums/size-type.enum';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types, type QueryFilter } from 'mongoose';

import {
  AppException,
  containsIgnoreCase,
  ErrorCode,
  paginate,
  type PaginatedResult,
} from '@/common';
import type { CompanyContext } from '@/modules/authz/authz.types';
import {
  ProductVariant,
  type ProductVariantDocument,
} from '@/modules/catalog/schemas/product-variant.schema';
import { Product, type ProductDocument } from '@/modules/catalog/schemas/product.schema';
import { User, type UserDocument } from '@/modules/users/schemas/user.schema';

import {
  InventorySort,
  MovementSort,
  StockStateFilter,
  type InventoryQueryDto,
  type LowStockQueryDto,
  type MovementQueryDto,
  type TransferQueryDto,
} from './dto/inventory-request.dto';
import {
  toInventoryView,
  toMovementView,
  toTransferView,
  type ActorFields,
  type InventoryDetailView,
  type InventoryMovementView,
  type InventoryView,
  type StockTransferResult,
  type StockTransferView,
  type VariantWithProduct,
} from './dto/inventory-response.dto';
import type { InventoryLocation } from './enums/inventory-location.enum';
import { ATTENTION_STATES, StockState } from './enums/stock-state.enum';
import { MOVEMENT_DIRECTION, MovementType } from './enums/movement-type.enum';
import {
  InventoryMovement,
  type InventoryMovementDocument,
} from './schemas/inventory-movement.schema';
import { Inventory, type InventoryDocument } from './schemas/inventory.schema';
import { StockTransfer, type StockTransferDocument } from './schemas/stock-transfer.schema';

/** How many recent entries the detail screen shows. Enough to explain, not a feed. */
const RECENT_MOVEMENT_LIMIT = 20;

/**
 * Ceiling on how many variant ids a catalog filter may resolve to.
 *
 * A search or a brand filter is answered by resolving the catalog to ids and
 * feeding them into the inventory query. That array has to stay bounded — a
 * filter matching an entire large catalog would build an `$in` of thousands and
 * push the query past what an index can help with. See the note on
 * `resolveVariantScope` for the aggregation this becomes if catalogs outgrow it.
 */
const MAX_RESOLVED_VARIANTS = 2000;

const DATE_RANGE_MESSAGE = 'The start of the range cannot be after its end.';

const INVENTORY_SORT_SPECS: Readonly<Record<InventorySort, Record<string, 1 | -1>>> = {
  // `_id` is the tiebreaker on every one. Without it two positions with the same
  // quantity can come back in a different order per request, and a paginated
  // list then shows one twice and skips the other.
  [InventorySort.RECENT]: { updatedAt: -1, _id: -1 },
  [InventorySort.OLDEST]: { updatedAt: 1, _id: 1 },
  [InventorySort.QUANTITY_ASC]: { quantity: 1, _id: 1 },
  [InventorySort.QUANTITY_DESC]: { quantity: -1, _id: -1 },
};

const MOVEMENT_SORT_SPECS: Readonly<Record<MovementSort, Record<string, 1 | -1>>> = {
  [MovementSort.NEWEST]: { createdAt: -1, _id: -1 },
  [MovementSort.OLDEST]: { createdAt: 1, _id: 1 },
};

/**
 * READS ONLY. Never changes a quantity — that is InventoryWriteService's job
 * alone, and keeping the two apart is what stops stock arithmetic leaking into
 * a query path where it would not be transactional.
 *
 * Every method is company-scoped through a verified {@link CompanyContext}.
 *
 * @see docs/inventory.md
 */
@Injectable()
export class InventoryQueryService {
  constructor(
    @InjectModel(Inventory.name)
    private readonly inventoryModel: Model<InventoryDocument>,
    @InjectModel(InventoryMovement.name)
    private readonly movementModel: Model<InventoryMovementDocument>,
    @InjectModel(ProductVariant.name)
    private readonly variantModel: Model<ProductVariantDocument>,
    @InjectModel(Product.name)
    private readonly productModel: Model<ProductDocument>,
    @InjectModel(User.name)
    private readonly userModel: Model<UserDocument>,
    @InjectModel(StockTransfer.name)
    private readonly transferModel: Model<StockTransferDocument>,
  ) {}

  /* ---------------------------------------------------------------------- */
  /* Inventory                                                              */
  /* ---------------------------------------------------------------------- */

  /**
   * One page of stock positions.
   *
   * @param states When supplied, restricts the page to these PERSISTED stock
   *   states and overrides `query.stockState`. Only {@link lowStock} passes it;
   *   it is not reachable from a request, which is what keeps the low-stock
   *   endpoint from being widened by a query parameter.
   */
  async list(
    context: CompanyContext,
    query: InventoryQueryDto,
    states?: readonly StockState[],
  ): Promise<PaginatedResult<InventoryView>> {
    const company = new Types.ObjectId(context.id);
    const filter: Record<string, unknown> = { company };

    if (query.location !== undefined) {
      filter['location'] = query.location;
    }

    if (states !== undefined) {
      filter['stockState'] = { $in: states };
    } else if (query.stockState === StockStateFilter.IN_STOCK) {
      // Quantity, not state: "has some" is a question about the number, and it
      // stays true for a position whose reorder policy says it is LOW.
      filter['quantity'] = { $gt: 0 };
    } else if (query.stockState === StockStateFilter.ATTENTION) {
      filter['stockState'] = { $in: ATTENTION_STATES };
    } else if (query.stockState === StockStateFilter.LOW) {
      filter['stockState'] = StockState.LOW;
    } else if (query.stockState === StockStateFilter.OUT_OF_STOCK) {
      // The PERSISTED state rather than `quantity: 0`, so this rides the
      // `(company, stockState, updatedAt)` index. The two agree by
      // construction — `calculateStockState` returns OUT_OF_STOCK for every
      // quantity at or below zero — and `migrate:phase12` backfills positions
      // written before the state existed.
      filter['stockState'] = StockState.OUT_OF_STOCK;
    }

    const scope = await this.resolveVariantScope(company, query);
    if (scope !== null) {
      if (scope.length === 0) {
        // Nothing in the catalog matched, so nothing can be in stock for it. An
        // empty `$in` would be an expensive way to say the same thing.
        return paginate<InventoryView>([], 0, query);
      }
      filter['variant'] = { $in: scope };
    }

    const sort = INVENTORY_SORT_SPECS[query.sort ?? InventorySort.RECENT];
    const scopedFilter = filter as QueryFilter<InventoryDocument>;

    const [positions, total] = await Promise.all([
      this.inventoryModel
        .find(scopedFilter)
        .sort(sort)
        .skip(query.skip)
        .limit(query.limit)
        .exec(),
      this.inventoryModel.countDocuments(scopedFilter).exec(),
    ]);

    const catalog = await this.loadCatalog(positions.map((position) => position.variant));

    return paginate(
      positions.map((position) => toInventoryView(position, catalog.get(position.variant.toString()))),
      total,
      query,
    );
  }

  /**
   * The low-stock screen.
   *
   * A THIN WRAPPER on `list`, not a second query path. Everything a position
   * needs on screen — the catalog join, the search resolution, the pagination
   * envelope — is the same work, and duplicating it would be duplicating the
   * places it can drift.
   *
   * Two differences, both deliberate:
   *
   *  1. The state filter is passed as an ARGUMENT, so no query parameter can
   *     widen the endpoint to include healthy stock.
   *  2. Emptiest first by default. On a list of things that need attention, the
   *     ones nearest zero are the ones somebody should look at, so the default
   *     order is the useful order rather than the most recently touched.
   */
  async lowStock(
    context: CompanyContext,
    query: LowStockQueryDto,
  ): Promise<PaginatedResult<InventoryView>> {
    const states = query.state === undefined ? ATTENTION_STATES : [query.state];

    // Mutated rather than spread: `skip` is a GETTER on PageQueryDto, and a
    // spread would copy its computed value into a plain object and drop the
    // prototype with it. The DTO is a fresh per-request instance, so setting a
    // default on it is local to this call.
    if (query.sort === undefined) query.sort = InventorySort.QUANTITY_ASC;

    return this.list(context, query, states);
  }

  /**
   * One position and its recent history.
   *
   * The two together are what makes the screen answer "what do we have, and how
   * did it get that way?" without a second request.
   */
  async findDetail(context: CompanyContext, inventoryId: string): Promise<InventoryDetailView> {
    const position = await this.findPositionOrThrow(context, inventoryId);

    const [catalog, movements] = await Promise.all([
      this.loadCatalog([position.variant]),
      this.movementModel
        .find({
          company: position.company,
          variant: position.variant,
          location: position.location,
        })
        .sort({ createdAt: -1, _id: -1 })
        .limit(RECENT_MOVEMENT_LIMIT)
        .exec(),
    ]);

    const actors = await this.loadActors(movements.map((movement) => movement.performedBy));
    const product = catalog.get(position.variant.toString());

    return {
      inventory: toInventoryView(position, product),
      recentMovements: movements.map((movement) =>
        toMovementView(movement, product, actors.get(movement.performedBy.toString())),
      ),
    };
  }

  /**
   * Every location a variant is held at.
   *
   * What the stock-out and transfer forms need: a person choosing where to take
   * stock from has to see what is actually available at each place, from the
   * server rather than from a remembered number.
   */
  async findPositionsForVariant(
    context: CompanyContext,
    variantId: string,
  ): Promise<InventoryView[]> {
    if (!Types.ObjectId.isValid(variantId)) {
      throw new AppException(
        ErrorCode.VARIANT_NOT_FOUND,
        'Product variant not found.',
        HttpStatus.NOT_FOUND,
      );
    }

    const company = new Types.ObjectId(context.id);
    const variant = new Types.ObjectId(variantId);

    // Scoped to the company, so a variant from another tenant resolves to no
    // positions rather than to somebody else's stock.
    const owned = await this.variantModel.exists({ _id: variant, company }).exec();
    if (owned === null) {
      throw new AppException(
        ErrorCode.VARIANT_NOT_FOUND,
        'Product variant not found.',
        HttpStatus.NOT_FOUND,
      );
    }

    const positions = await this.inventoryModel
      .find({ company, variant })
      .sort({ location: 1 })
      .exec();

    const catalog = await this.loadCatalog([variant]);
    const product = catalog.get(variantId);

    return positions.map((position) => toInventoryView(position, product));
  }

  /* ---------------------------------------------------------------------- */
  /* Movements                                                              */
  /* ---------------------------------------------------------------------- */

  /**
   * The full history of ONE stock position, paginated.
   *
   * ============ WHY THIS EXISTS ALONGSIDE `listMovements` ============
   * `findDetail` already returns the ten most recent movements, which is what
   * the detail screen opens with. This is what "see everything" leads to, and
   * it is a genuinely different query: bounded to one position, and unbounded
   * in depth.
   *
   * A client could express it as `listMovements` with `variant` and `location`
   * — that is exactly what this delegates to — but only by first reading the
   * position to learn which variant and location it holds. Doing that read
   * here saves the round trip AND makes the id in the URL the thing being
   * authorised, so an id belonging to another company 404s before any movement
   * is touched.
   *
   * The type and date filters still apply on top. The variant and location do
   * not come from the query and cannot be overridden by it — a "this
   * position's history" endpoint that could be pointed at another position
   * would be an endpoint whose name lies.
   * ==================================================================
   */
  async listPositionMovements(
    context: CompanyContext,
    inventoryId: string,
    query: MovementQueryDto,
  ): Promise<PaginatedResult<InventoryMovementView>> {
    const position = await this.findPositionOrThrow(context, inventoryId);

    // Mutated rather than spread: `skip` is a getter on PageQueryDto, and a
    // spread would copy its computed value and drop the prototype with it. The
    // DTO is a fresh per-request instance, so this is local to the call.
    query.variant = position.variant.toString();
    query.location = position.location;
    // A product filter would widen the result past this position. Cleared
    // rather than rejected: it is meaningless here, not hostile.
    query.product = undefined;

    return this.listMovements(context, query);
  }

  async listMovements(
    context: CompanyContext,
    query: MovementQueryDto,
  ): Promise<PaginatedResult<InventoryMovementView>> {
    const company = new Types.ObjectId(context.id);
    const filter: Record<string, unknown> = { company };

    if (query.location !== undefined) filter['location'] = query.location;
    if (query.type !== undefined) filter['type'] = query.type;
    if (query.referenceType !== undefined) filter['referenceType'] = query.referenceType;

    if (query.variant !== undefined && Types.ObjectId.isValid(query.variant)) {
      filter['variant'] = new Types.ObjectId(query.variant);
    }
    if (query.performedBy !== undefined && Types.ObjectId.isValid(query.performedBy)) {
      filter['performedBy'] = new Types.ObjectId(query.performedBy);
    }

    // A product filter resolves to its variants: the ledger records variants,
    // because that is the granularity stock actually moves at.
    if (query.product !== undefined && Types.ObjectId.isValid(query.product)) {
      const variants = await this.variantModel
        .find({ company, product: new Types.ObjectId(query.product) })
        .select('_id')
        .lean()
        .exec();

      if (variants.length === 0) {
        return paginate<InventoryMovementView>([], 0, query);
      }
      filter['variant'] = { $in: variants.map((variant) => variant._id) };
    }

    const range = this.buildDateRange(query);
    if (range !== null) {
      filter['createdAt'] = range;
    }

    const sort = MOVEMENT_SORT_SPECS[query.sort ?? MovementSort.NEWEST];
    const scopedFilter = filter as QueryFilter<InventoryMovementDocument>;

    const [movements, total] = await Promise.all([
      this.movementModel
        .find(scopedFilter)
        .sort(sort)
        .skip(query.skip)
        .limit(query.limit)
        .exec(),
      this.movementModel.countDocuments(scopedFilter).exec(),
    ]);

    const [catalog, actors] = await Promise.all([
      this.loadCatalog(movements.map((movement) => movement.variant)),
      this.loadActors(movements.map((movement) => movement.performedBy)),
    ]);

    return paginate(
      movements.map((movement) =>
        toMovementView(
          movement,
          catalog.get(movement.variant.toString()),
          actors.get(movement.performedBy.toString()),
        ),
      ),
      total,
      query,
    );
  }

  /* ---------------------------------------------------------------------- */
  /* Transfers                                                              */
  /* ---------------------------------------------------------------------- */

  async listTransfers(
    context: CompanyContext,
    query: TransferQueryDto,
  ): Promise<PaginatedResult<StockTransferView>> {
    const filter: Record<string, unknown> = { company: new Types.ObjectId(context.id) };
    if (query.variant !== undefined && Types.ObjectId.isValid(query.variant)) {
      // Any transfer with a line for this variant.
      filter['lines.variant'] = new Types.ObjectId(query.variant);
    }
    const scopedFilter = filter as QueryFilter<StockTransferDocument>;

    const [transfers, total] = await Promise.all([
      this.transferModel
        .find(scopedFilter)
        // `_id` breaks ties, so a page boundary never shows one twice.
        .sort({ createdAt: -1, _id: -1 })
        .skip(query.skip)
        .limit(query.limit)
        .exec(),
      this.transferModel.countDocuments(scopedFilter).exec(),
    ]);

    return paginate(await this.projectTransfers(transfers), total, query);
  }

  /** Scoped to the caller's company: another tenant's id is simply not found. */
  async findTransfer(context: CompanyContext, id: string): Promise<StockTransferView> {
    const transfer = Types.ObjectId.isValid(id)
      ? await this.transferModel
          .findOne({ _id: new Types.ObjectId(id), company: new Types.ObjectId(context.id) })
          .exec()
      : null;
    if (transfer === null) {
      throw new AppException(
        ErrorCode.NOT_FOUND,
        'That transfer could not be found.',
        HttpStatus.NOT_FOUND,
      );
    }
    const [view] = await this.projectTransfers([transfer]);
    return view!;
  }

  /** A transfer's mutation result: the usual projection plus its record. */
  async projectTransferOutcome(outcome: {
    inventory: InventoryDocument[];
    movements: InventoryMovementDocument[];
    replayed: boolean;
    transfer: StockTransferDocument | null;
  }): Promise<StockTransferResult> {
    const [projected, transfers] = await Promise.all([
      this.projectOutcome(outcome),
      outcome.transfer === null ? Promise.resolve([]) : this.projectTransfers([outcome.transfer]),
    ]);
    return { ...projected, transfer: transfers[0] ?? null };
  }

  private async projectTransfers(
    transfers: readonly StockTransferDocument[],
  ): Promise<StockTransferView[]> {
    const [catalog, actors] = await Promise.all([
      this.loadCatalog(transfers.flatMap((transfer) => transfer.lines.map((line) => line.variant))),
      this.loadActors(transfers.map((transfer) => transfer.transferredBy)),
    ]);
    return transfers.map((transfer) =>
      toTransferView(transfer, catalog, actors.get(transfer.transferredBy.toString())),
    );
  }

  /**
   * Projects a completed stock operation onto the wire shape.
   *
   * Lives here rather than in the controller because the loaders it needs are
   * here, and because the write service deliberately returns DOCUMENTS — Phase 6
   * and 7 will call it directly and have no use for an HTTP projection.
   */
  async projectOutcome(outcome: {
    inventory: InventoryDocument[];
    movements: InventoryMovementDocument[];
    replayed: boolean;
  }): Promise<{
    inventory: InventoryView[];
    movements: InventoryMovementView[];
    replayed: boolean;
  }> {
    const variantIds = [
      ...outcome.inventory.map((position) => position.variant),
      ...outcome.movements.map((movement) => movement.variant),
    ];

    const [catalog, actors] = await Promise.all([
      this.loadCatalog(variantIds),
      this.loadActors(outcome.movements.map((movement) => movement.performedBy)),
    ]);

    return {
      inventory: outcome.inventory.map((position) =>
        toInventoryView(position, catalog.get(position.variant.toString())),
      ),
      movements: outcome.movements.map((movement) =>
        toMovementView(
          movement,
          catalog.get(movement.variant.toString()),
          actors.get(movement.performedBy.toString()),
        ),
      ),
      replayed: outcome.replayed,
    };
  }

  /**
   * Recomputes a position from its ledger. INTERNAL — no endpoint exposes it.
   *
   * The reconciliation foundation from section 53. Its purpose is to let a test
   * assert that the current quantity and the sum of the history agree, which is
   * the one invariant that would otherwise only be checked by counting a shelf.
   *
   * NOT how current stock is read. Section 52 is explicit that summing a growing
   * ledger on every request is the wrong design, and this exists precisely so
   * that rule can be verified rather than merely trusted.
   */
  async computeQuantityFromLedger(
    context: CompanyContext,
    variantId: string,
    location: InventoryLocation,
  ): Promise<number> {
    const movements = await this.movementModel
      .find({
        company: new Types.ObjectId(context.id),
        variant: new Types.ObjectId(variantId),
        location,
      })
      .sort({ createdAt: 1, _id: 1 })
      .exec();

    return movements.reduce((running, movement) => {
      const direction = MOVEMENT_DIRECTION[movement.type];
      // An adjustment carries its own sign; every other type takes direction
      // from its type and a positive quantity.
      return direction === 0 ? running + movement.quantity : running + direction * movement.quantity;
    }, 0);
  }

  /* ---------------------------------------------------------------------- */
  /* Internals                                                              */
  /* ---------------------------------------------------------------------- */

  private async findPositionOrThrow(
    context: CompanyContext,
    inventoryId: string,
  ): Promise<InventoryDocument> {
    if (!Types.ObjectId.isValid(inventoryId)) {
      throw new AppException(
        ErrorCode.INVENTORY_NOT_FOUND,
        'Stock position not found.',
        HttpStatus.NOT_FOUND,
      );
    }

    const position = await this.inventoryModel
      .findOne({
        _id: new Types.ObjectId(inventoryId),
        company: new Types.ObjectId(context.id),
      })
      .exec();

    if (position === null) {
      throw new AppException(
        ErrorCode.INVENTORY_NOT_FOUND,
        'Stock position not found.',
        HttpStatus.NOT_FOUND,
      );
    }

    return position;
  }

  /**
   * Turns catalog-shaped filters into the set of variant ids they permit.
   *
   * Inventory holds NO text and no brand or category — the catalog owns those,
   * and duplicating them here would create a second place for them to be wrong.
   * So a search or a brand filter is resolved against the catalog first, and its
   * answer feeds the inventory query as an `$in`.
   *
   * Returns `null` when no catalog filter was supplied, which means "do not
   * restrict by variant at all" — distinct from an empty array, which means
   * "nothing matched".
   *
   * KNOWN CEILING: the `$in` is capped at MAX_RESOLVED_VARIANTS. Past that the
   * right shape is an aggregation that `$lookup`s the catalog and filters
   * server-side; it is not built now because it complicates the paired count
   * query for a scale this application has not reached.
   */
  private async resolveVariantScope(
    company: Types.ObjectId,
    query: InventoryQueryDto,
  ): Promise<Types.ObjectId[] | null> {
    const hasCatalogFilter =
      query.search !== undefined ||
      query.variant !== undefined ||
      query.product !== undefined ||
      query.brand !== undefined ||
      query.category !== undefined ||
      query.sizeType !== undefined;

    if (!hasCatalogFilter) {
      return null;
    }

    const variantFilter: Record<string, unknown> = { company };

    if (query.variant !== undefined && Types.ObjectId.isValid(query.variant)) {
      variantFilter['_id'] = new Types.ObjectId(query.variant);
    }
    if (query.sizeType !== undefined) {
      // A legacy variant without a stored size type counts as BIG — what the
      // migration backfills.
      variantFilter['sizeType'] =
        query.sizeType === SizeType.BIG ? { $in: [SizeType.BIG, null] } : query.sizeType;
    }

    // Product-shaped filters narrow to a product set first, then to its variants.
    const productFilter: Record<string, unknown> = { company };
    let needsProductLookup = false;

    if (query.product !== undefined && Types.ObjectId.isValid(query.product)) {
      productFilter['_id'] = new Types.ObjectId(query.product);
      needsProductLookup = true;
    }
    if (query.brand !== undefined && Types.ObjectId.isValid(query.brand)) {
      productFilter['brand'] = new Types.ObjectId(query.brand);
      needsProductLookup = true;
    }
    if (query.category !== undefined && Types.ObjectId.isValid(query.category)) {
      productFilter['category'] = new Types.ObjectId(query.category);
      needsProductLookup = true;
    }

    // The product-shaped filters, resolved to a product set once. Used both as a
    // restriction on the variant query and, with a search term, as the thing the
    // text match is applied within.
    const productScope = needsProductLookup
      ? await this.productModel
          .find(productFilter)
          .select('_id')
          .limit(MAX_RESOLVED_VARIANTS)
          .lean()
          .exec()
      : null;

    if (productScope !== null) {
      if (productScope.length === 0) {
        return [];
      }
      variantFilter['product'] = { $in: productScope.map((product) => product._id) };
    }

    const search = containsIgnoreCase(query.search);

    if (search !== null) {
      // Search spans BOTH collections: article number and name live on the
      // product, SKU and barcode on the variant. So the product-side matches are
      // resolved to ids first, and one variant query then unions the two sides.
      const textMatchedProducts = await this.productModel
        .find({ ...productFilter, $or: [{ articleNo: search }, { articleName: search }] })
        .select('_id')
        .limit(MAX_RESOLVED_VARIANTS)
        .lean()
        .exec();

      const alternatives: Record<string, unknown>[] = [{ sku: search }, { barcode: search }];
      if (textMatchedProducts.length > 0) {
        alternatives.push({ product: { $in: textMatchedProducts.map((product) => product._id) } });
      }
      variantFilter['$or'] = alternatives;
    }

    const variants = await this.variantModel
      .find(variantFilter)
      .select('_id')
      .limit(MAX_RESOLVED_VARIANTS)
      .lean()
      .exec();

    return variants.map((variant) => variant._id);
  }

  /**
   * Loads the catalog rows a page of positions or movements refers to.
   *
   * Two batched queries for the whole page rather than two per row — the N+1
   * that would otherwise make a 20-row list 41 round trips.
   */
  private async loadCatalog(
    variantIds: readonly Types.ObjectId[],
  ): Promise<Map<string, VariantWithProduct>> {
    const unique = [...new Set(variantIds.map((id) => id.toString()))];
    if (unique.length === 0) {
      return new Map();
    }

    const variants = await this.variantModel
      .find({ _id: { $in: unique.map((id) => new Types.ObjectId(id)) } })
      .exec();

    const productIds = [...new Set(variants.map((variant) => variant.product.toString()))];
    const products =
      productIds.length === 0
        ? []
        : await this.productModel
            .find({ _id: { $in: productIds.map((id) => new Types.ObjectId(id)) } })
            .exec();

    const productById = new Map(products.map((product) => [product._id.toString(), product]));

    return new Map(
      variants.map((variant) => [
        variant._id.toString(),
        { variant, product: productById.get(variant.product.toString()) ?? null },
      ]),
    );
  }

  /** Names for the `performedBy` column. Batched for the same reason. */
  private async loadActors(
    actorIds: readonly Types.ObjectId[],
  ): Promise<Map<string, ActorFields>> {
    const unique = [...new Set(actorIds.map((id) => id.toString()))];
    if (unique.length === 0) {
      return new Map();
    }

    const users = await this.userModel
      .find({ _id: { $in: unique.map((id) => new Types.ObjectId(id)) } })
      .select('name')
      .lean()
      .exec();

    return new Map(
      users.map((user) => [user._id.toString(), { id: user._id.toString(), name: user.name }]),
    );
  }

  /**
   * Inclusive date bounds.
   *
   * An inverted range is REFUSED rather than silently answered with nothing —
   * an empty page would read as "nothing happened in that window" when the real
   * problem is that the window runs backwards.
   */
  private buildDateRange(query: MovementQueryDto): Record<string, Date> | null {
    const from = query.from === undefined ? null : new Date(query.from);
    const to = query.to === undefined ? null : new Date(query.to);

    if (from !== null && to !== null && from.getTime() > to.getTime()) {
      throw new AppException(
        ErrorCode.VALIDATION_ERROR,
        DATE_RANGE_MESSAGE,
        HttpStatus.BAD_REQUEST,
      );
    }

    if (from === null && to === null) {
      return null;
    }

    const range: Record<string, Date> = {};
    if (from !== null) range['$gte'] = from;
    if (to !== null) range['$lte'] = to;
    return range;
  }
}

/** Re-exported so tests can assert against the same type list the ledger uses. */
export { MovementType };
