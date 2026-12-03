import { HttpStatus, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { createHash } from 'node:crypto';
import { Model, Types, type ClientSession } from 'mongoose';

import { AppException, ErrorCode } from '@/common';
import { AuditService, auditText, type AuditActor } from '@/modules/audit/audit.service';
import { AuditAction } from '@/modules/audit/enums/audit-action.enum';
import { AuditTargetType } from '@/modules/audit/enums/audit-target.enum';
import type { CompanyContext } from '@/modules/authz/authz.types';
import { Product, type ProductDocument } from '@/modules/catalog/schemas/product.schema';
import {
  ProductVariant,
  type ProductVariantDocument,
} from '@/modules/catalog/schemas/product-variant.schema';
import { SequenceService } from '@/modules/sequences/sequence.service';
import type { AuthUser } from '@/modules/users/dto/auth-user.dto';

import {
  OPENING_STOCK_REASON,
  type OpeningStockDto,
  type ReorderSettingsDto,
  type StockAdjustmentDto,
  type StockInDto,
  type StockOutDto,
  type StockReturnDto,
  type StockTransferBatchDto,
  type StockTransferDto,
} from './dto/inventory-request.dto';
import { InventoryLocation, INVENTORY_LOCATION_LABEL } from './enums/inventory-location.enum';
import {
  MOVEMENT_DIRECTION,
  MovementReferenceType,
  MovementType,
} from './enums/movement-type.enum';
import {
  InventoryMovement,
  type InventoryMovementDocument,
} from './schemas/inventory-movement.schema';
import {
  Inventory,
  MAX_INVENTORY_QUANTITY,
  type InventoryDocument,
} from './schemas/inventory.schema';
import {
  formatTransferNumber,
  STOCK_TRANSFER_SEQUENCE,
  StockTransfer,
  transferLineKey,
  type StockTransferDocument,
} from './schemas/stock-transfer.schema';
import { NotificationType } from '@/modules/notifications/enums/notification-type.enum';
import { StockAlertService } from '@/modules/notifications/stock-alert.service';

import { StockState } from './enums/stock-state.enum';
import { shouldNotifyTransition, suggestedReplenishment } from './stock-state';
import {
  incrementQuantityPipeline,
  reorderPolicyPipeline,
  setQuantityPipeline,
} from './stock-state.pipeline';
import { TransactionService } from './transaction.service';

const DUPLICATE_KEY_ERROR_CODE = 11000;

const VARIANT_NOT_FOUND_MESSAGE = 'Product variant not found.';
const VARIANT_INACTIVE_MESSAGE =
  'This variant is inactive and cannot take new stock movements.';
const SAME_LOCATION_MESSAGE = 'Choose two different locations for a transfer.';
const DUPLICATE_TRANSFER_LINE_MESSAGE =
  'Each item can appear only once in a transfer. Combine the quantities into one line.';
const KEY_REUSED_MESSAGE =
  'This idempotency key was already used for a different operation. Use a new key.';
const CAPACITY_MESSAGE = `A single stock position cannot exceed ${String(MAX_INVENTORY_QUANTITY)} units.`;
const STALE_COUNT_MESSAGE =
  'The stock changed while you were counting. Reload and count again.';
const DUPLICATE_OPENING_LINE_MESSAGE =
  'Each item can appear only once per location in opening stock.';
const OPENING_STOCK_EXISTS_MESSAGE =
  'This item already has stock at this location. Use an adjustment to correct it.';

/**
 * Prefix of the keys an opening-stock request derives for its lines after the
 * first. Reserved in the request DTOs, so no client key can collide with one.
 */
const OPENING_STOCK_LINE_KEY_PREFIX = 'opn_';

/**
 * The ledger key for one line of an opening-stock request.
 *
 * Every line is an ADJUSTMENT, and `(company, idempotencyKey, type)` is unique,
 * so each needs its own key. The FIRST line keeps the client's key itself: that
 * is what lets `findReplay` see the key as spent if a client later reuses it
 * for a stock-in or an adjustment. The others are derived from it, so a retry
 * recomputes exactly the same keys.
 */
export function openingStockLineKey(requestKey: string, lineIndex: number): string {
  if (lineIndex === 0) return requestKey;
  const digest = createHash('sha256').update(requestKey).digest('hex').slice(0, 40);
  return `${OPENING_STOCK_LINE_KEY_PREFIX}${digest}_${String(lineIndex)}`;
}

/**
 * What a completed (or replayed) stock operation produced.
 *
 * Documents rather than views: the controller projects, so the service stays
 * usable by Phase 6 and 7 without them having to go through a wire shape.
 */
export interface StockOperationOutcome {
  inventory: InventoryDocument[];
  movements: InventoryMovementDocument[];
  replayed: boolean;
}

/**
 * A transfer's outcome, with its record. `transfer` is null only when replaying
 * a transfer made before transfer records existed.
 */
export interface StockTransferOutcome extends StockOperationOutcome {
  transfer: StockTransferDocument | null;
}

/** One transfer request, of one line or many, after validation. */
interface TransferRequest {
  fromLocation: InventoryLocation;
  toLocation: InventoryLocation;
  lines: readonly { variant: string; quantity: number }[];
  reason?: string | undefined;
  idempotencyKey: string;
  /**
   * Whether a shortfall names its line (`line <index>`, `variant <id>`).
   *
   * Set by the ENDPOINT, not derived from the line count: the batch endpoint
   * promises those constraints for every shortfall, a one-line batch included,
   * while `POST /inventory/transfers` keeps the exact error shape it always had.
   */
  indexLines: boolean;
}

/**
 * What another module supplies when moving stock inside its own transaction.
 *
 * Distinct from the HTTP DTOs on purpose. Those describe a request a person
 * made; this describes a stock movement a DOCUMENT caused, so it carries the
 * reference and the agreed unit cost, and it takes an already-computed
 * fingerprint rather than deriving one from a request body it never saw.
 */
export interface SessionStockInput {
  variantId: string;
  location: InventoryLocation;
  /** Positive whole units. */
  quantity: number;
  idempotencyKey: string;
  /** Computed by the caller over ITS request, not over this input. */
  requestFingerprint: string;
  reason?: string | undefined;
  referenceType?: MovementReferenceType | undefined;
  referenceId?: Types.ObjectId | undefined;
  /** Integer paise. Recorded on the movement, never written back to the catalog. */
  unitCostPaise?: number | undefined;
  /** Pre-minted movement id, when the caller must reference it before it exists. */
  movementId?: Types.ObjectId | undefined;
  /**
   * Permits the movement even though the variant has been retired.
   *
   * DEFAULT FALSE, and it must stay that way: a retired variant is one nobody
   * should be buying or selling any more, and the usual answer is to refuse.
   *
   * The exception is stock coming BACK. A customer returning goods bought last
   * month does not care that the line was discontinued since, and refusing would
   * be absurd twice over — it would strand the customer, and it would make a
   * sale's RETURNED state unreachable, leaving FULFILLED as the real terminal
   * state for any discontinued product. Taking goods back is not a new
   * commercial act; it is the undoing of an old one.
   */
  allowInactiveVariant?: boolean | undefined;
}

/** The semantic inputs a fingerprint is computed over. */
interface OperationIdentity {
  operation: string;
  variant: string;
  quantity?: number;
  physicalQuantity?: number;
  location?: InventoryLocation;
  fromLocation?: InventoryLocation;
  toLocation?: InventoryLocation;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isDuplicateKeyError(value: unknown): boolean {
  return isRecord(value) && value['code'] === DUPLICATE_KEY_ERROR_CODE;
}

/**
 * A stable digest of what the caller asked for.
 *
 * Key ordering is fixed by listing the fields explicitly rather than by
 * serialising the DTO, because `JSON.stringify` follows insertion order and two
 * requests that differ only in the order their JSON arrived would otherwise
 * fingerprint differently — turning a legitimate retry into a false conflict.
 *
 * `reason` is deliberately EXCLUDED. It is a human note, not part of what the
 * operation does, and a client that retried with a tidied-up wording should get
 * its replay rather than a rejection.
 */
function fingerprint(identity: OperationIdentity): string {
  const canonical = [
    identity.operation,
    identity.variant,
    identity.quantity ?? '',
    identity.physicalQuantity ?? '',
    identity.location ?? '',
    identity.fromLocation ?? '',
    identity.toLocation ?? '',
  ].join('|');

  return createHash('sha256').update(canonical).digest('hex');
}

/**
 * THE authoritative owner of every stock transition.
 *
 * Nothing else in the application changes a quantity. There is no
 * `PATCH /inventory/:id`, and future Purchase and Sale modules will call the
 * five methods below rather than touching the collections — that is the whole
 * reason the stock arithmetic lives in one place. Section 78 names the contract:
 *
 *   receiveStock   goods in            (PURCHASE)
 *   issueStock     goods out           (SALE)
 *   returnStock    goods back in       (SALES_RETURN)
 *   adjustStock    correct to a count  (ADJUSTMENT)
 *   transferStock  move between places (TRANSFER_OUT + TRANSFER_IN)
 *
 * THREE PROPERTIES HOLD FOR ALL OF THEM.
 *
 * 1. ATOMIC. Every operation runs inside a MongoDB transaction, so the position
 *    and its ledger entry commit together or not at all. Without a
 *    transaction-capable deployment the operation is REFUSED rather than
 *    half-applied — see TransactionService for why there is no compensating
 *    fallback.
 *
 * 2. CONCURRENCY-SAFE. Stock is never read, tested and then written. A decrease
 *    is a single conditional update whose filter carries the guard
 *    (`quantity: { $gte: n }`), so two people selling the last five units
 *    cannot both succeed: one update matches, the other does not, and the loser
 *    is told there is not enough stock. The transaction retries write conflicts
 *    and the filter is re-evaluated on each attempt.
 *
 * 3. IDEMPOTENT. Every operation carries a client key. A repeat with the same
 *    key and the same payload replays the original result without touching
 *    stock; a repeat with a different payload is refused.
 *
 * @see docs/inventory.md
 */
/**
 * Which audit action a single-location movement is.
 *
 * A table rather than a chain of `if`s because the mapping is not one-to-one
 * with the ledger's own vocabulary: `MovementType.SALE` means "goods left" to
 * the ledger, and the audit trail calls that a stock-out, because that is the
 * operation a person performed. A sale FULFILMENT is a different event and is
 * recorded by the sales module.
 *
 * Partial on purpose. The transfer types never reach here — a transfer is its
 * own method — and listing them would imply this path could produce one.
 */
const SINGLE_LOCATION_AUDIT_ACTION: Partial<Record<MovementType, AuditAction>> = {
  [MovementType.PURCHASE]: AuditAction.INVENTORY_STOCK_IN,
  [MovementType.SALE]: AuditAction.INVENTORY_STOCK_OUT,
  [MovementType.SALES_RETURN]: AuditAction.INVENTORY_SALES_RETURN,
  [MovementType.PURCHASE_RETURN]: AuditAction.INVENTORY_PURCHASE_RETURN,
};

/** The verb each of those reads as in a summary a person will skim. */
const SINGLE_LOCATION_AUDIT_VERB: Partial<Record<MovementType, string>> = {
  [MovementType.PURCHASE]: 'Received',
  [MovementType.SALE]: 'Issued',
  [MovementType.SALES_RETURN]: 'Returned',
  [MovementType.PURCHASE_RETURN]: 'Returned to supplier',
};

@Injectable()
export class InventoryWriteService {
  constructor(
    @InjectModel(Inventory.name)
    private readonly inventoryModel: Model<InventoryDocument>,
    @InjectModel(InventoryMovement.name)
    private readonly movementModel: Model<InventoryMovementDocument>,
    @InjectModel(ProductVariant.name)
    private readonly variantModel: Model<ProductVariantDocument>,
    @InjectModel(Product.name)
    private readonly productModel: Model<ProductDocument>,
    @InjectModel(StockTransfer.name)
    private readonly transferModel: Model<StockTransferDocument>,
    private readonly transactions: TransactionService,
    private readonly sequences: SequenceService,
    private readonly alerts: StockAlertService,
    private readonly audit: AuditService,
  ) {}

  /* ---------------------------------------------------------------------- */
  /* Audit (Phase 14)                                                       */
  /* ---------------------------------------------------------------------- */

  /**
   * Records that a stock operation happened — AFTER it has committed.
   *
   * ==================== WHY IT IS AN AFTER-COMMIT HOOK ====================
   * Three properties fall out of using the same mechanism the low-stock alerts
   * use, and all three are required rather than convenient:
   *
   * 1. NOTHING IS RECORDED FOR WORK THAT ROLLED BACK. A hook registered inside
   *    a transaction that aborts is discarded unrun — see
   *    `TransactionService.run`'s `finally`. So an over-transfer that fails the
   *    stock guard, or a sale line that cannot be issued, leaves no audit
   *    record claiming it succeeded. Section 16.
   *
   * 2. NOTHING IS RECORDED TWICE ON A RETRY. A write-conflict retry discards
   *    the attempt's hooks along with its writes, and an idempotent REPLAY
   *    never enters the transaction at all — `findReplay` returns before
   *    `commit` is called. One committed operation, one record. Section 54.
   *
   * 3. AUDITING CANNOT FAIL A STOCK MOVEMENT. The hook runs after the commit,
   *    where the worst it can do is not happen, and `AuditService.record` does
   *    not throw in any case. The cost is the documented window in section 72.
   *
   * The values are captured as primitives HERE, before the hook closes over
   * them, so the record describes the operation as it committed rather than
   * whatever the documents look like when the hook eventually runs.
   * =======================================================================
   */
  private registerOperationAudit(
    session: ClientSession,
    context: CompanyContext,
    actor: AuditActor,
    event: {
      action: AuditAction;
      inventoryId: string;
      summary: string;
      metadata: Record<string, unknown>;
    },
  ): void {
    this.transactions.onCommitted(session, async () => {
      await this.audit.record(context, actor, {
        action: event.action,
        targetType: AuditTargetType.INVENTORY,
        targetId: event.inventoryId,
        summary: event.summary,
        // Section 13: a reference and a few figures, never a copy of the
        // movement. `InventoryMovement` remains the detailed ledger, and two
        // copies of the same fact are two things that can disagree.
        metadata: event.metadata,
      });
    });
  }

  /* ---------------------------------------------------------------------- */
  /* Low-stock alerting (Phase 12)                                          */
  /* ---------------------------------------------------------------------- */

  /**
   * Registers a low-stock or out-of-stock alert if this write crossed a
   * boundary.
   *
   * ==================== WHY IT IS SHAPED LIKE THIS ====================
   * Three properties, and each one is load-bearing.
   *
   * 1. IT DECIDES FROM THE DOCUMENT THE DATABASE RETURNED. `previousStockState`
   *    and `stockState` were written by the same atomic pipeline that changed
   *    the quantity, so the pair is a real transition rather than two reads
   *    this process stitched together. Two concurrent sales that both cross the
   *    reorder point produce two different `stateVersion` values, and the
   *    unique index on the notification collection turns the loser into a
   *    harmless duplicate-key.
   *
   * 2. IT REGISTERS, IT DOES NOT SEND. The work runs from an after-commit hook.
   *    Nothing about a notification can fail a stock movement, a purchase
   *    receipt or a sale fulfilment — which is the rule sections 13, 14 and 47
   *    all state in different words.
   *
   * 3. IT NEVER THROWS. A position that cannot be described is a notification
   *    that does not get sent, never an operation that fails.
   * ====================================================================
   */
  private registerStockAlert(
    session: ClientSession,
    context: CompanyContext,
    position: InventoryDocument,
  ): void {
    // Muted positions keep an accurate state and produce no alerts. See
    // `Inventory.isReorderEnabled`.
    if (!position.isReorderEnabled) return;

    if (!shouldNotifyTransition(position.previousStockState, position.stockState)) return;

    const type =
      position.stockState === StockState.OUT_OF_STOCK
        ? NotificationType.OUT_OF_STOCK
        : NotificationType.LOW_STOCK;

    // Captured now; read post-commit. Copying the primitives here rather than
    // holding the document means the hook cannot observe a later mutation.
    const snapshot = {
      companyId: context.id,
      inventoryId: position._id.toString(),
      variantId: position.variant.toString(),
      location: String(position.location),
      quantity: position.quantity,
      reorderPoint: position.reorderPoint,
      reorderTarget: position.reorderTarget,
      suggestedReplenishment: suggestedReplenishment(position.quantity, position.reorderTarget),
      stateVersion: position.stateVersion,
      type,
    };

    this.transactions.onCommitted(session, async () => {
      // The catalog lookup happens HERE, after the commit — a notification's
      // wording is not worth two extra reads inside a stock transaction.
      const label = await this.describeVariant(position.variant);
      await this.alerts.announce({ ...snapshot, label });
    });
  }

  /**
   * "Nike Air Max · 9 / Black" — what a person recognises on a lock screen.
   *
   * Falls back through SKU to the raw id rather than failing: an alert with an
   * awkward title is worth far more than no alert.
   */
  private async describeVariant(variantId: Types.ObjectId): Promise<string> {
    try {
      const variant = await this.variantModel.findById(variantId).lean().exec();
      if (variant === null) return String(variantId);

      const product = await this.productModel.findById(variant.product).lean().exec();
      const attributes = [variant.size, variant.color, variant.sizeType ?? 'BIG'].filter(
        (part): part is string => typeof part === 'string' && part !== '',
      );

      const name = product?.articleName ?? variant.sku;
      return attributes.length === 0 ? name : `${name} · ${attributes.join(' / ')}`;
    } catch {
      return String(variantId);
    }
  }

  /* ---------------------------------------------------------------------- */
  /* Public operations                                                      */
  /* ---------------------------------------------------------------------- */

  /**
   * Moves stock INSIDE A TRANSACTION SOMEBODY ELSE OPENED.
   *
   * THE SINGLE INTEGRATION POINT for every other module, and the only sanctioned
   * way for one to change stock as part of its own unit of work. Receiving a
   * purchase order, or fulfilling a sale, has to update its own documents AND
   * move stock together or not at all — so that module opens the transaction and
   * calls one of the three wrappers below with its session.
   *
   * IT IS THE SAME STOCK LOGIC AS THE PUBLIC OPERATIONS. `applyIncrease`,
   * `applyDecrease`, `resolveVariant` and `insertMovement` are the very functions
   * `receiveStock`, `issueStock` and `returnStock` use, so the `$gte` guard, the
   * capacity ceiling, the upsert-on-first-stock behaviour, the before/after
   * snapshots and the tenant check are identical. There is no second
   * implementation to drift.
   *
   * WHAT IS DELIBERATELY ABSENT, and why:
   *
   *   - No `assertAvailable`. The caller already asserted it to open the
   *     transaction it is handing over. Re-checking would be harmless but would
   *     imply this could be called without one, which it cannot.
   *
   *   - No `findReplay`, and no `commit`. Idempotency is enforced ONE LEVEL UP,
   *     on the document the client actually retried — a purchase receipt, or a
   *     sale's fulfilment record. Replaying here instead would let that document
   *     commit with its stock quietly skipped. The movement still carries a key
   *     and a fingerprint derived from that document, so the ledger's own unique
   *     index remains a backstop, and a duplicate aborts the whole transaction
   *     rather than being swallowed.
   *
   *   - No catching of anything. An error here must abort the caller's
   *     transaction; that is the entire guarantee.
   *
   * @see docs/purchasing.md and docs/sales.md
   */
  private async moveStockInSession(
    session: ClientSession,
    context: CompanyContext,
    actor: AuthUser,
    input: SessionStockInput,
    type: MovementType,
  ): Promise<StockOperationOutcome> {
    // Derived from the type rather than passed alongside it. MOVEMENT_DIRECTION
    // already states which way each type moves stock, and a second copy of that
    // fact at every call site is a sign error waiting to happen.
    const direction = MOVEMENT_DIRECTION[type];
    if (direction === 0) {
      // Only ADJUSTMENT is directionless, and it carries its sign on the
      // quantity. It has no session-aware entry point and must not gain one
      // through here, where the arithmetic below would silently do nothing.
      throw new AppException(
        ErrorCode.INTERNAL_SERVER_ERROR,
        'This movement type cannot be applied through the session-aware path.',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }

    // Re-read in the session, so the variant is checked against the same
    // snapshot the rest of the transaction sees — and so a variant deactivated
    // mid-transaction cannot slip through.
    const variant = await this.resolveVariant(
      context,
      input.variantId,
      session,
      input.allowInactiveVariant === true,
    );
    const company = new Types.ObjectId(context.id);

    const position =
      direction === 1
        ? await this.applyIncrease(session, company, variant._id, input.location, input.quantity)
        : await this.applyDecrease(session, company, variant._id, input.location, input.quantity);

    const after = position.quantity;
    // `direction` is what makes this arithmetic correct for both cases: a
    // decrease means the position was HIGHER before, an increase lower.
    const before = after - direction * input.quantity;

    const entry = await this.insertMovement(session, {
      company,
      variant: variant._id,
      type,
      // POSITIVE for every type here — direction comes from the type, so the
      // ledger never mixes two sign conventions. Only ADJUSTMENT is signed.
      quantity: input.quantity,
      location: input.location,
      inventoryBefore: before,
      inventoryAfter: after,
      idempotencyKey: input.idempotencyKey,
      requestFingerprint: input.requestFingerprint,
      reason: input.reason,
      performedBy: new Types.ObjectId(actor.id),
      referenceType: input.referenceType,
      referenceId: input.referenceId,
      unitCostPaise: input.unitCostPaise,
      _id: input.movementId,
    });

    this.registerStockAlert(session, context, position);

    return { inventory: [position], movements: [entry], replayed: false };
  }

  /**
   * Goods arriving, inside the caller's transaction. Phase 6 receiving.
   *
   * Creates the position if this is the first stock there.
   */
  async receiveStockInSession(
    session: ClientSession,
    context: CompanyContext,
    actor: AuthUser,
    input: SessionStockInput,
  ): Promise<StockOperationOutcome> {
    return this.moveStockInSession(session, context, actor, input, MovementType.PURCHASE);
  }

  /**
   * Goods leaving, inside the caller's transaction. Phase 7 sales fulfilment.
   *
   * REFUSES RATHER THAN GOING NEGATIVE, and the refusal aborts the caller's
   * whole transaction — which is exactly what a multi-line sale needs: if the
   * third line cannot be issued, the first two are rolled back with it. The
   * guard lives in `applyDecrease`'s update filter, so the database decides and
   * no interleaving of two concurrent sales can oversell.
   */
  async issueStockInSession(
    session: ClientSession,
    context: CompanyContext,
    actor: AuthUser,
    input: SessionStockInput,
  ): Promise<StockOperationOutcome> {
    return this.moveStockInSession(session, context, actor, input, MovementType.SALE);
  }

  /**
   * Goods coming back, inside the caller's transaction. Phase 7 sales returns.
   *
   * Same shape as a receipt, different cause — and the cause is what the ledger
   * records, so a return is never mistaken for a purchase.
   */
  async returnStockInSession(
    session: ClientSession,
    context: CompanyContext,
    actor: AuthUser,
    input: SessionStockInput,
  ): Promise<StockOperationOutcome> {
    return this.moveStockInSession(session, context, actor, input, MovementType.SALES_RETURN);
  }

  /**
   * Goods going BACK to a supplier, inside the caller's transaction. Purchase
   * returns. A decrease: refused rather than going negative, exactly like a sale.
   */
  async returnToSupplierInSession(
    session: ClientSession,
    context: CompanyContext,
    actor: AuthUser,
    input: SessionStockInput,
  ): Promise<StockOperationOutcome> {
    return this.moveStockInSession(session, context, actor, input, MovementType.PURCHASE_RETURN);
  }

  /** Goods arriving. Creates the position if this is the first stock there. */
  async receiveStock(
    context: CompanyContext,
    actor: AuthUser,
    dto: StockInDto,
  ): Promise<StockOperationOutcome> {
    return this.runSingleLocation(context, actor, {
      type: MovementType.PURCHASE,
      operation: 'stock-in',
      variantId: dto.variant,
      location: dto.location,
      delta: dto.quantity,
      idempotencyKey: dto.idempotencyKey,
      ...(dto.reason === undefined ? {} : { reason: dto.reason }),
      identity: {
        operation: 'stock-in',
        variant: dto.variant,
        quantity: dto.quantity,
        location: dto.location,
      },
    });
  }

  /** Goods leaving. Refuses rather than going negative. */
  async issueStock(
    context: CompanyContext,
    actor: AuthUser,
    dto: StockOutDto,
  ): Promise<StockOperationOutcome> {
    return this.runSingleLocation(context, actor, {
      type: MovementType.SALE,
      operation: 'stock-out',
      variantId: dto.variant,
      location: dto.location,
      delta: -dto.quantity,
      idempotencyKey: dto.idempotencyKey,
      ...(dto.reason === undefined ? {} : { reason: dto.reason }),
      identity: {
        operation: 'stock-out',
        variant: dto.variant,
        quantity: dto.quantity,
        location: dto.location,
      },
    });
  }

  /** Goods coming back. Same shape as a receipt, different cause. */
  async returnStock(
    context: CompanyContext,
    actor: AuthUser,
    dto: StockReturnDto,
  ): Promise<StockOperationOutcome> {
    return this.runSingleLocation(context, actor, {
      // A customer bringing goods back without a sale on record. `operation`
      // stays 'return' so idempotency keys recorded before the split still replay.
      type: MovementType.SALES_RETURN,
      operation: 'return',
      variantId: dto.variant,
      location: dto.location,
      delta: dto.quantity,
      idempotencyKey: dto.idempotencyKey,
      ...(dto.reason === undefined ? {} : { reason: dto.reason }),
      identity: {
        operation: 'return',
        variant: dto.variant,
        quantity: dto.quantity,
        location: dto.location,
      },
    });
  }

  /**
   * Corrects a position to a counted quantity.
   *
   * The DELTA IS COMPUTED SERVER-SIDE from the count and the quantity found at
   * that moment, so a sale landing between the count and the confirmation cannot
   * turn a correct count into a wrong adjustment. `expectedQuantity`, when
   * supplied, additionally refuses the whole thing if the figure the counter was
   * looking at is no longer current.
   *
   * A zero delta is ALLOWED and recorded. "Counted, and it matched" is evidence
   * the count happened, which is exactly what an audit wants; dropping it would
   * make a verified shelf indistinguishable from one nobody checked.
   */
  async adjustStock(
    context: CompanyContext,
    actor: AuthUser,
    dto: StockAdjustmentDto,
  ): Promise<StockOperationOutcome> {
    this.transactions.assertAvailable();

    const identity: OperationIdentity = {
      operation: 'adjustment',
      variant: dto.variant,
      physicalQuantity: dto.physicalQuantity,
      location: dto.location,
    };
    const digest = fingerprint(identity);

    const replay = await this.findReplay(context, dto.idempotencyKey, digest);
    if (replay !== null) {
      return replay;
    }
    await this.assertKeyNotSpentOnTransfer(context, dto.idempotencyKey);

    const variant = await this.resolveVariant(context, dto.variant);
    const company = new Types.ObjectId(context.id);

    return this.commit(context, dto.idempotencyKey, digest, async (session) => {
      const existing = await this.inventoryModel
        .findOne({ company, variant: variant._id, location: dto.location })
        .session(session)
        .exec();

      const before = existing?.quantity ?? 0;

      // A compare-and-set on what the counter was shown. Not a concurrency
      // guard — the transaction is that — but a guard on the HUMAN's premise.
      if (dto.expectedQuantity !== undefined && dto.expectedQuantity !== before) {
        /*
         * THE FIGURES TRAVEL WITH THE REFUSAL.
         *
         * "The stock changed, reload and count again" is true and nearly
         * useless: it sends somebody back to a list to find out what it
         * changed TO, and the number they physically counted is still correct.
         * Carrying all three figures lets the client show the conflict as a
         * review — what you were shown, what it is now, what you counted —
         * so the person can decide in place.
         *
         * Same `constraints` shape as `throwInsufficientStock`, so the client
         * has one parser for structured refusals rather than two.
         */
        throw new AppException(
          ErrorCode.INVENTORY_CONFLICT,
          STALE_COUNT_MESSAGE,
          HttpStatus.CONFLICT,
          [
            {
              field: 'physicalQuantity',
              constraints: [
                `expected ${String(dto.expectedQuantity)}`,
                `current ${String(before)}`,
                `counted ${String(dto.physicalQuantity)}`,
                `location ${dto.location}`,
              ],
            },
          ],
        );
      }

      const after = dto.physicalQuantity;
      const delta = after - before;

      await this.inventoryModel
        .updateOne(
          { company, variant: variant._id, location: dto.location },
          // Absolute rather than a delta — an adjustment says what the count IS
          // — but through the same pipeline, so the state is derived by exactly
          // the rule every other mutation uses.
          setQuantityPipeline(after),
          { upsert: true, session, updatePipeline: true },
        )
        .exec();

      const movement = await this.insertMovement(session, {
        company,
        variant: variant._id,
        // Signed: the sign IS the meaning of an adjustment.
        type: MovementType.ADJUSTMENT,
        quantity: delta,
        location: dto.location,
        inventoryBefore: before,
        inventoryAfter: after,
        idempotencyKey: dto.idempotencyKey,
        requestFingerprint: digest,
        reason: dto.reason,
        performedBy: new Types.ObjectId(actor.id),
      });

      const position = await this.readPosition(session, company, variant._id, dto.location);
      if (position !== null) this.registerStockAlert(session, context, position);

      /*
       * Recorded even when the delta is zero, for the same reason the ledger
       * records it: "counted, and it matched" is evidence the shelf was
       * checked, and an audit trail that only shows corrections cannot tell a
       * verified count from one nobody performed.
       *
       * The signed delta is the metadata that matters — an adjustment's sign IS
       * its meaning — alongside the before and after, which are the two figures
       * an investigator compares.
       */
      this.registerOperationAudit(session, context, actor, {
        action: AuditAction.INVENTORY_ADJUSTMENT,
        inventoryId: (position?._id ?? '').toString(),
        summary:
          `Adjusted ${auditText(variant.sku, 40)} at ${dto.location} ` +
          `from ${String(before)} to ${String(after)}`,
        metadata: {
          delta,
          quantityBefore: before,
          quantityAfter: after,
          location: dto.location,
          variantId: variant._id.toString(),
          sku: variant.sku,
          ...(dto.reason === undefined ? {} : { reason: dto.reason }),
        },
      });

      return { inventory: position === null ? [] : [position], movements: [movement] };
    });
  }

  /**
   * Stock that was on the shelves before the app was: `POST /inventory/opening-stock`.
   *
   * ONLY FOR POSITIONS THAT HAVE NEVER EXISTED. A position is created by its
   * first movement, so one that exists has history, and putting "opening" stock
   * on top of it would count the same pairs twice. Such a line refuses the whole
   * request, naming the line; a correction to a known position is an adjustment.
   *
   * Each line is an ADJUSTMENT from 0 to the count, with the reason "Opening
   * stock" (and the note after it): a count, not a purchase, so purchase reports
   * never mistake old stock for new buying, and the ledger still explains every
   * position from its own movements. All lines land in one transaction or none
   * do; a half-entered stocktake is worse than a refused one.
   */
  async recordOpeningStock(
    context: CompanyContext,
    actor: AuthUser,
    dto: OpeningStockDto,
  ): Promise<StockOperationOutcome> {
    const seen = new Set<string>();
    for (const [index, line] of dto.lines.entries()) {
      const slot = `${line.variant}@${line.location}`;
      if (seen.has(slot)) {
        throw new AppException(
          ErrorCode.VALIDATION_ERROR,
          DUPLICATE_OPENING_LINE_MESSAGE,
          HttpStatus.BAD_REQUEST,
          [
            {
              field: 'lines',
              constraints: [
                `line ${String(index)}`,
                `variant ${line.variant}`,
                `location ${line.location}`,
              ],
            },
          ],
        );
      }
      seen.add(slot);
    }

    this.transactions.assertAvailable();

    const digest = fingerprint({
      operation: 'opening-stock',
      // The lines in the order sent, as for a batch transfer.
      variant: dto.lines
        .map((line) => `${line.variant}@${line.location}:${String(line.quantity)}`)
        .join(','),
    });

    const replay = await this.findOpeningStockReplay(context, dto, digest);
    if (replay !== null) {
      return replay;
    }
    await this.assertKeyNotSpentOnTransfer(context, dto.idempotencyKey);

    // In order, so the first bad line is the one reported.
    const variants: ProductVariantDocument[] = [];
    for (const line of dto.lines) {
      variants.push(await this.resolveVariant(context, line.variant));
    }

    const company = new Types.ObjectId(context.id);
    const performedBy = new Types.ObjectId(actor.id);
    const reason =
      dto.note === undefined ? OPENING_STOCK_REASON : `${OPENING_STOCK_REASON}: ${dto.note}`;
    const totalQuantity = dto.lines.reduce((sum, line) => sum + line.quantity, 0);

    try {
      const result = await this.transactions.run(async (session) => {
        const inventory: InventoryDocument[] = [];
        const movements: InventoryMovementDocument[] = [];

        for (const [index, line] of dto.lines.entries()) {
          const variant = variants[index]!;
          const filter = { company, variant: variant._id, location: line.location };

          // Inside the transaction, so a stock-in landing a moment ago is seen.
          const existing = await this.inventoryModel.findOne(filter).session(session).exec();
          if (existing !== null) {
            throw new AppException(
              ErrorCode.INVENTORY_CONFLICT,
              OPENING_STOCK_EXISTS_MESSAGE,
              HttpStatus.CONFLICT,
              [
                {
                  field: 'lines',
                  constraints: [
                    `line ${String(index)}`,
                    `variant ${variant._id.toString()}`,
                    `location ${line.location}`,
                    `current ${String(existing.quantity)}`,
                  ],
                },
              ],
            );
          }

          await this.inventoryModel
            .updateOne(filter, setQuantityPipeline(line.quantity), {
              upsert: true,
              session,
              updatePipeline: true,
            })
            .exec();

          movements.push(
            await this.insertMovement(session, {
              company,
              variant: variant._id,
              type: MovementType.ADJUSTMENT,
              quantity: line.quantity,
              location: line.location,
              inventoryBefore: 0,
              inventoryAfter: line.quantity,
              idempotencyKey: openingStockLineKey(dto.idempotencyKey, index),
              requestFingerprint: digest,
              reason,
              performedBy,
            }),
          );

          const position = await this.readPosition(session, company, variant._id, line.location);
          if (position !== null) {
            inventory.push(position);
            this.registerStockAlert(session, context, position);
          }
        }

        // ONE record: entering a stocktake was one decision by one person.
        this.registerOperationAudit(session, context, actor, {
          action: AuditAction.INVENTORY_ADJUSTMENT,
          inventoryId: (inventory[0]?._id ?? '').toString(),
          summary:
            `Opening stock: ${String(totalQuantity)} units across ` +
            `${String(dto.lines.length)} positions`,
          metadata: {
            openingStock: true,
            totalQuantity,
            lineCount: dto.lines.length,
            reason,
          },
        });

        return { inventory, movements };
      });
      return { ...result, replayed: false };
    } catch (error: unknown) {
      if (!isDuplicateKeyError(error)) {
        throw error;
      }
      // An identical request committed while this one was in flight: replay it.
      const raced = await this.findOpeningStockReplay(context, dto, digest);
      if (raced === null) throw error;
      return raced;
    }
  }

  /**
   * Moves ONE variant between two locations: `POST /inventory/transfers`.
   *
   * A one-line transfer. The fingerprint is computed exactly as it always was,
   * so a retry of a transfer made before transfer records existed still
   * recognises its original movements.
   */
  async transferStock(
    context: CompanyContext,
    actor: AuthUser,
    dto: StockTransferDto,
  ): Promise<StockTransferOutcome> {
    const digest = fingerprint({
      operation: 'transfer',
      variant: dto.variant,
      quantity: dto.quantity,
      fromLocation: dto.fromLocation,
      toLocation: dto.toLocation,
    });

    return this.transferLines(
      context,
      actor,
      {
        fromLocation: dto.fromLocation,
        toLocation: dto.toLocation,
        lines: [{ variant: dto.variant, quantity: dto.quantity }],
        reason: dto.reason,
        idempotencyKey: dto.idempotencyKey,
        indexLines: false,
      },
      digest,
    );
  }

  /** Several variants, one transfer, one number: `POST /inventory/transfers/batch`. */
  async transferStockBatch(
    context: CompanyContext,
    actor: AuthUser,
    dto: StockTransferBatchDto,
  ): Promise<StockTransferOutcome> {
    const digest = fingerprint({
      operation: 'transfer-batch',
      // The lines in the order sent. The same items in another order is a
      // different body, and treating it as the same request would be a guess.
      variant: dto.lines.map((line) => `${line.variant}:${String(line.quantity)}`).join(','),
      fromLocation: dto.fromLocation,
      toLocation: dto.toLocation,
    });

    return this.transferLines(context, actor, { ...dto, indexLines: true }, digest);
  }

  /**
   * THE transfer, of one line or many.
   *
   * FOUR WRITES PER LINE THAT MUST ALL LAND: source down, destination up, and a
   * ledger entry for each leg — plus the transfer record. This is the operation
   * that makes a transaction non-negotiable: a source decremented without its
   * destination credited is stock that has silently ceased to exist. With many
   * lines, one short line aborts them all; a half-done delivery is worse than a
   * refused one, because nobody can tell which half happened.
   *
   * IDEMPOTENCY lives on the record: its unique `(company, idempotencyKey)` is
   * written FIRST in the transaction, so a concurrent duplicate aborts before any
   * stock moves, and a retry replays the record. A one-line transfer's legs
   * still carry the request's key (as transfers always have); a multi-line
   * transfer's legs carry a key per line — see `transferLineKey`.
   */
  private async transferLines(
    context: CompanyContext,
    actor: AuthUser,
    request: TransferRequest,
    digest: string,
  ): Promise<StockTransferOutcome> {
    if (request.fromLocation === request.toLocation) {
      // Refused before anything else: a transfer to the same place changes
      // nothing, and recording ledger entries for it would put noise in the
      // history that an auditor then has to explain away.
      throw new AppException(
        ErrorCode.SAME_LOCATION_TRANSFER,
        SAME_LOCATION_MESSAGE,
        HttpStatus.BAD_REQUEST,
      );
    }

    const seen = new Set<string>();
    for (const line of request.lines) {
      if (seen.has(line.variant)) {
        throw new AppException(
          ErrorCode.VALIDATION_ERROR,
          DUPLICATE_TRANSFER_LINE_MESSAGE,
          HttpStatus.BAD_REQUEST,
          [{ field: 'lines', constraints: [`variant ${line.variant} appears more than once`] }],
        );
      }
      seen.add(line.variant);
    }

    this.transactions.assertAvailable();

    const replay = await this.findTransferReplay(context, request.idempotencyKey, digest);
    if (replay !== null) {
      return replay;
    }

    const company = new Types.ObjectId(context.id);

    // In order, so the first bad line is the one reported.
    const variants: ProductVariantDocument[] = [];
    for (const line of request.lines) {
      variants.push(await this.resolveVariant(context, line.variant));
    }

    // NOT the guard — the conditional update inside the transaction is — but an
    // early refusal for the common "not enough stock" case, so it does not
    // spend a transfer number.
    const held = await this.inventoryModel
      .find({
        company,
        variant: { $in: variants.map((variant) => variant._id) },
        location: request.fromLocation,
      })
      .select({ variant: 1, quantity: 1 })
      .lean()
      .exec();
    const available = new Map(held.map((position) => [position.variant.toString(), position.quantity]));
    for (const [index, line] of request.lines.entries()) {
      const variant = variants[index]!;
      if ((available.get(variant._id.toString()) ?? 0) < line.quantity) {
        // Look for the key once more before refusing. A same-key, same-body
        // request that committed since the replay check above may be exactly
        // what emptied the source; this request is its retry, so it gets that
        // transfer back, not a 409 claiming the stock was never there.
        const committed = await this.findTransferReplay(context, request.idempotencyKey, digest);
        if (committed !== null) return committed;

        await this.throwInsufficientStock(
          null,
          company,
          variant._id,
          request.fromLocation,
          line.quantity,
          request.indexLines ? { index, variantId: variant._id } : undefined,
        );
      }
    }

    // Allocated OUTSIDE the transaction, as SequenceService requires: a
    // transfer that still fails leaves a gap in the numbers, never a duplicate.
    const year = new Date().getUTCFullYear();
    const transferNumber = formatTransferNumber(
      year,
      await this.sequences.next(context.id, STOCK_TRANSFER_SEQUENCE, year),
    );

    // Minted now, so the record can name every movement before they exist, and
    // a retried transaction writes the same ids and keys.
    const transferId = new Types.ObjectId();
    const legs = request.lines.map((line, index) => ({
      index,
      quantity: line.quantity,
      variant: variants[index]!,
      outId: new Types.ObjectId(),
      inId: new Types.ObjectId(),
      key: transferLineKey(request.idempotencyKey, transferId, index, request.lines.length),
    }));
    const totalQuantity = legs.reduce((sum, leg) => sum + leg.quantity, 0);
    const performedBy = new Types.ObjectId(actor.id);

    let outcome: StockOperationOutcome;
    try {
      const result = await this.transactions.run(async (session) => {
        await this.transferModel.create(
          [
            {
              _id: transferId,
              company,
              transferNumber,
              fromLocation: request.fromLocation,
              toLocation: request.toLocation,
              lines: legs.map((leg) => ({
                variant: leg.variant._id,
                quantity: leg.quantity,
                outMovement: leg.outId,
                inMovement: leg.inId,
              })),
              totalQuantity,
              ...(request.reason === undefined ? {} : { reason: request.reason }),
              transferredBy: performedBy,
              idempotencyKey: request.idempotencyKey,
              requestFingerprint: digest,
            },
          ],
          { session },
        );

        const movements: InventoryMovementDocument[] = [];
        let firstSourceId: Types.ObjectId | null = null;

        for (const leg of legs) {
          // Source first, and CONDITIONALLY: the `$gte` guard in the filter is
          // what makes an over-transfer impossible rather than merely unlikely.
          const source = await this.inventoryModel
            .findOneAndUpdate(
              {
                company,
                variant: leg.variant._id,
                location: request.fromLocation,
                quantity: { $gte: leg.quantity },
              },
              incrementQuantityPipeline(-leg.quantity),
              { returnDocument: 'after', session, updatePipeline: true },
            )
            .exec();

          if (source === null) {
            await this.throwInsufficientStock(
              session,
              company,
              leg.variant._id,
              request.fromLocation,
              leg.quantity,
              request.indexLines ? { index: leg.index, variantId: leg.variant._id } : undefined,
            );
          }

          const sourceAfter = source?.quantity ?? 0;
          firstSourceId ??= source?._id ?? null;

          const destination = await this.inventoryModel
            .findOneAndUpdate(
              { company, variant: leg.variant._id, location: request.toLocation },
              incrementQuantityPipeline(leg.quantity),
              { upsert: true, returnDocument: 'after', session, updatePipeline: true },
            )
            .exec();

          const destinationAfter = destination?.quantity ?? leg.quantity;

          // Checked AFTER the increment because the transaction makes it free
          // to be wrong here: throwing aborts everything.
          this.assertWithinCapacity(destinationAfter);

          const shared = {
            company,
            variant: leg.variant._id,
            quantity: leg.quantity,
            idempotencyKey: leg.key,
            requestFingerprint: digest,
            reason: request.reason,
            performedBy,
            referenceType: MovementReferenceType.TRANSFER,
            referenceId: transferId,
          };
          movements.push(
            await this.insertMovement(session, {
              ...shared,
              _id: leg.outId,
              type: MovementType.TRANSFER_OUT,
              location: request.fromLocation,
              counterpartLocation: request.toLocation,
              inventoryBefore: sourceAfter + leg.quantity,
              inventoryAfter: sourceAfter,
            }),
            await this.insertMovement(session, {
              ...shared,
              _id: leg.inId,
              type: MovementType.TRANSFER_IN,
              location: request.toLocation,
              counterpartLocation: request.fromLocation,
              inventoryBefore: destinationAfter - leg.quantity,
              inventoryAfter: destinationAfter,
            }),
          );

          // Both sides are evaluated, so the rule stays "every mutated position
          // is considered" rather than "the ones we guessed could matter".
          if (source !== null) this.registerStockAlert(session, context, source);
          if (destination !== null) this.registerStockAlert(session, context, destination);
        }

        /*
         * ONE record for a transfer, however many lines and legs it wrote. The
         * audit trail answers "who moved stock between locations", and that was
         * one decision by one person. The target is the first line's SOURCE
         * position, where the stock left from and an investigation starts.
         */
        const only = legs.length === 1 ? legs[0] : undefined;
        this.registerOperationAudit(session, context, actor, {
          action: AuditAction.INVENTORY_TRANSFER,
          inventoryId: (firstSourceId ?? '').toString(),
          summary:
            only === undefined
              ? `Transferred ${String(totalQuantity)} units of ${String(legs.length)} items ` +
                `from ${request.fromLocation} to ${request.toLocation} (${transferNumber})`
              : `Transferred ${String(only.quantity)} x ${auditText(only.variant.sku, 40)} ` +
                `from ${request.fromLocation} to ${request.toLocation} (${transferNumber})`,
          metadata: {
            transferNumber,
            transferId: transferId.toString(),
            fromLocation: request.fromLocation,
            toLocation: request.toLocation,
            totalQuantity,
            lineCount: legs.length,
            ...(only === undefined
              ? {}
              : {
                  quantity: only.quantity,
                  variantId: only.variant._id.toString(),
                  sku: only.variant.sku,
                }),
          },
        });

        const inventory = await this.currentTransferPositions(
          session,
          company,
          variants.map((variant) => variant._id),
          request.fromLocation,
          request.toLocation,
        );

        return { inventory, movements };
      });
      outcome = { ...result, replayed: false };
    } catch (error: unknown) {
      if (!isDuplicateKeyError(error)) {
        throw error;
      }
      // A concurrent duplicate committed first. Its record is the answer.
      const lost = await this.findTransferReplay(context, request.idempotencyKey, digest);
      if (lost === null) throw error;
      return lost;
    }

    const transfer = await this.transferModel.findById(transferId).exec();
    return { ...outcome, transfer };
  }

  /**
   * What a retried transfer request gets back, or null when the key is new.
   *
   * The record first. Then, for a transfer made before records existed, its
   * movements, which carry the request's key — `findReplay` also refuses a key
   * already used by some other operation with a different body.
   */
  private async findTransferReplay(
    context: CompanyContext,
    idempotencyKey: string,
    digest: string,
  ): Promise<StockTransferOutcome | null> {
    const company = new Types.ObjectId(context.id);
    const record = await this.transferModel.findOne({ company, idempotencyKey }).exec();

    if (record !== null) {
      if (record.requestFingerprint !== digest) {
        throw new AppException(
          ErrorCode.IDEMPOTENCY_KEY_REUSED,
          KEY_REUSED_MESSAGE,
          HttpStatus.CONFLICT,
        );
      }
      const [movements, inventory] = await Promise.all([
        this.movementModel
          .find({ company, referenceType: MovementReferenceType.TRANSFER, referenceId: record._id })
          // Pre-minted in leg order, so `_id` order is OUT, IN per line.
          .sort({ _id: 1 })
          .exec(),
        this.currentTransferPositions(
          null,
          company,
          record.lines.map((line) => line.variant),
          record.fromLocation,
          record.toLocation,
        ),
      ]);
      return { inventory, movements, replayed: true, transfer: record };
    }

    const legacy = await this.findReplay(context, idempotencyKey, digest);
    return legacy === null ? null : { ...legacy, transfer: null };
  }

  /**
   * The CURRENT positions a transfer touched: per line, source then destination.
   * Current rather than historical, because a client that has just acted or
   * retried needs to know what is true now.
   */
  private async currentTransferPositions(
    session: ClientSession | null,
    company: Types.ObjectId,
    variantIds: readonly Types.ObjectId[],
    fromLocation: InventoryLocation,
    toLocation: InventoryLocation,
  ): Promise<InventoryDocument[]> {
    const positions: InventoryDocument[] = await this.inventoryModel
      .find({ company, variant: { $in: [...variantIds] }, location: { $in: [fromLocation, toLocation] } })
      .session(session)
      .exec();
    const byKey = new Map<string, InventoryDocument>();
    for (const position of positions) {
      byKey.set(`${position.variant.toString()}:${position.location}`, position);
    }

    const ordered: InventoryDocument[] = [];
    for (const variant of variantIds) {
      for (const location of [fromLocation, toLocation]) {
        const position = byKey.get(`${variant.toString()}:${location}`);
        if (position !== undefined) ordered.push(position);
      }
    }
    return ordered;
  }

  /* ---------------------------------------------------------------------- */
  /* Reorder policy (Phase 12)                                              */
  /* ---------------------------------------------------------------------- */

  /**
   * Sets the reorder point, target and mute flag on one position.
   *
   * ==================== NOT A STOCK MUTATION ====================
   * No transaction, no movement, no idempotency key — nothing here changes how
   * much stock exists, so none of the machinery that protects the count
   * applies. What it changes is when the system SPEAKS, which is why it sits
   * behind its own permission (`inventory:reorder_settings`) rather than
   * `inventory:adjust`.
   * ==============================================================
   *
   * ==================== WHY IT ALERTS ====================
   * A policy change can create a low-stock condition without a unit moving:
   * a point of 100 on a position holding 20 makes it LOW immediately. Not
   * alerting here would leave a hole rather than avoid noise — the position is
   * already LOW when the next sale arrives, so `previousStockState` and
   * `stockState` would match and no later movement would ever announce it. It
   * would stay silent until it hit zero.
   *
   * It is also not a spam risk: this runs once per deliberate human edit, and
   * the same `stateVersion` deduplication covers a double-tapped save.
   * =======================================================
   */
  async updateReorderSettings(
    context: CompanyContext,
    actor: AuditActor,
    inventoryId: string,
    dto: ReorderSettingsDto,
  ): Promise<InventoryDocument> {
    if (!Types.ObjectId.isValid(inventoryId)) {
      throw new AppException(
        ErrorCode.NOT_FOUND,
        'That stock position could not be found.',
        HttpStatus.NOT_FOUND,
      );
    }

    const company = new Types.ObjectId(context.id);
    const current = await this.inventoryModel
      .findOne({ _id: new Types.ObjectId(inventoryId), company })
      .exec();

    if (current === null) {
      throw new AppException(
        ErrorCode.NOT_FOUND,
        'That stock position could not be found.',
        HttpStatus.NOT_FOUND,
      );
    }

    // PATCH semantics: an omitted field keeps its stored value, an explicit
    // null clears it. `undefined` and `null` mean different things here, so the
    // comparison is against `undefined` specifically.
    const reorderPoint = dto.reorderPoint === undefined ? current.reorderPoint : dto.reorderPoint;
    const reorderTarget =
      dto.reorderTarget === undefined ? current.reorderTarget : dto.reorderTarget;
    const isReorderEnabled = dto.isReorderEnabled ?? current.isReorderEnabled;

    // Checked HERE rather than in the DTO because it is a comparison against
    // the STORED value whenever only one of the two is being changed — sending
    // just `{ reorderPoint: 80 }` against a stored target of 50 has to fail,
    // and a DTO cannot see the 50.
    if (reorderPoint !== null && reorderTarget !== null && reorderTarget < reorderPoint) {
      throw new AppException(
        ErrorCode.VALIDATION_ERROR,
        `Reorder target (${reorderTarget}) must be at least the reorder point (${reorderPoint}). ` +
          'Restocking to below the level that triggers the alert would raise it again immediately.',
        // BAD_REQUEST, matching every other `VALIDATION_ERROR` in the codebase
        // and the global pipe's own rejections. A caller should not have to
        // learn two status codes for "your input was wrong".
        HttpStatus.BAD_REQUEST,
      );
    }

    const updated = await this.inventoryModel
      .findOneAndUpdate(
        { _id: current._id, company },
        reorderPolicyPipeline({ reorderPoint, reorderTarget, isReorderEnabled }),
        { returnDocument: 'after', updatePipeline: true },
      )
      .exec();

    if (updated === null) {
      // Deleted between the read and the write. Nothing to report but the
      // truth: it is not there now.
      throw new AppException(
        ErrorCode.NOT_FOUND,
        'That stock position could not be found.',
        HttpStatus.NOT_FOUND,
      );
    }

    if (
      updated.isReorderEnabled &&
      shouldNotifyTransition(updated.previousStockState, updated.stockState)
    ) {
      const label = await this.describeVariant(updated.variant);

      // Awaited, unlike the after-commit path, because there is no stock
      // mutation to protect here — and `announce` never throws, so the settings
      // update cannot fail because of a notification either way.
      await this.alerts.announce({
        companyId: context.id,
        inventoryId: updated._id.toString(),
        variantId: updated.variant.toString(),
        location: String(updated.location),
        quantity: updated.quantity,
        reorderPoint: updated.reorderPoint,
        reorderTarget: updated.reorderTarget,
        suggestedReplenishment: suggestedReplenishment(updated.quantity, updated.reorderTarget),
        stateVersion: updated.stateVersion,
        type:
          updated.stockState === StockState.OUT_OF_STOCK
            ? NotificationType.OUT_OF_STOCK
            : NotificationType.LOW_STOCK,
        label,
      });
    }

    /*
     * ============ NOT AN AFTER-COMMIT HOOK, AND WHY ============
     * There is no transaction here. This is one conditional update on one
     * document, and the audit write happens after it has returned — which is
     * the same guarantee the hooks give, reached more directly.
     *
     * Awaited rather than fired and forgotten so the ordering is observable:
     * the settings change is durable before the record of it exists, never the
     * other way round. `record` does not throw, so this cannot fail the update.
     * ===========================================================
     *
     * Recorded unconditionally rather than only on a change. A PATCH that
     * resends the current thresholds is rare and, unlike a product form
     * resubmitting itself, it is a deliberate act on the one setting that
     * decides whether the company is warned about empty shelves — "somebody
     * looked at the alarm and confirmed it" is worth a line.
     */
    await this.audit.record(context, actor, {
      action: AuditAction.INVENTORY_REORDER_SETTINGS_UPDATED,
      targetType: AuditTargetType.INVENTORY,
      targetId: updated._id,
      summary:
        `Set reorder policy at ${updated.location} to ` +
        `${updated.reorderPoint === null ? 'no point' : `point ${String(updated.reorderPoint)}`}` +
        `${updated.reorderTarget === null ? '' : `, target ${String(updated.reorderTarget)}`}` +
        `${updated.isReorderEnabled ? '' : ' (alerts off)'}`,
      metadata: {
        previousReorderPoint: current.reorderPoint,
        reorderPoint: updated.reorderPoint,
        previousReorderTarget: current.reorderTarget,
        reorderTarget: updated.reorderTarget,
        previousAlertsEnabled: current.isReorderEnabled,
        alertsEnabled: updated.isReorderEnabled,
        location: updated.location,
        variantId: updated.variant.toString(),
      },
    });

    return updated;
  }

  /* ---------------------------------------------------------------------- */
  /* Internals                                                             */
  /* ---------------------------------------------------------------------- */

  private async runSingleLocation(
    context: CompanyContext,
    actor: AuthUser,
    operation: {
      type: MovementType;
      operation: string;
      variantId: string;
      location: InventoryLocation;
      /** Positive to add, negative to remove. */
      delta: number;
      idempotencyKey: string;
      reason?: string;
      identity: OperationIdentity;
    },
  ): Promise<StockOperationOutcome> {
    this.transactions.assertAvailable();

    const digest = fingerprint(operation.identity);

    const replay = await this.findReplay(context, operation.idempotencyKey, digest);
    if (replay !== null) {
      return replay;
    }
    await this.assertKeyNotSpentOnTransfer(context, operation.idempotencyKey);

    const variant = await this.resolveVariant(context, operation.variantId);
    const company = new Types.ObjectId(context.id);
    const magnitude = Math.abs(operation.delta);

    return this.commit(context, operation.idempotencyKey, digest, async (session) => {
      const position =
        operation.delta > 0
          ? await this.applyIncrease(session, company, variant._id, operation.location, magnitude)
          : await this.applyDecrease(session, company, variant._id, operation.location, magnitude);

      const after = position.quantity;
      const before = after - operation.delta;

      const movement = await this.insertMovement(session, {
        company,
        variant: variant._id,
        type: operation.type,
        // POSITIVE for everything except an adjustment; direction comes from
        // the type, so the ledger never mixes two sign conventions.
        quantity: magnitude,
        location: operation.location,
        inventoryBefore: before,
        inventoryAfter: after,
        idempotencyKey: operation.idempotencyKey,
        requestFingerprint: digest,
        reason: operation.reason,
        performedBy: new Types.ObjectId(actor.id),
      });

      this.registerStockAlert(session, context, position);
      this.registerOperationAudit(session, context, actor, {
        action: SINGLE_LOCATION_AUDIT_ACTION[operation.type] ?? AuditAction.INVENTORY_STOCK_IN,
        inventoryId: position._id.toString(),
        summary:
          `${SINGLE_LOCATION_AUDIT_VERB[operation.type] ?? 'Moved'} ` +
          `${String(magnitude)} x ${auditText(variant.sku, 40)} at ${operation.location}`,
        metadata: {
          quantity: magnitude,
          location: operation.location,
          variantId: variant._id.toString(),
          sku: variant.sku,
          quantityAfter: after,
        },
      });

      return { inventory: [position], movements: [movement] };
    });
  }

  /**
   * Adds stock, creating the position if it does not exist.
   *
   * The upsert is what makes a first-ever stock-in work without a provisioning
   * step, and the unique index on `(company, variant, location)` is what makes
   * two concurrent first-ever stock-ins collapse into one row incremented twice
   * rather than two rows each holding half.
   */
  private async applyIncrease(
    session: ClientSession,
    company: Types.ObjectId,
    variant: Types.ObjectId,
    location: InventoryLocation,
    quantity: number,
  ): Promise<InventoryDocument> {
    /*
     * A PIPELINE, not `$inc`. The quantity change and the stock-state
     * derivation are one atomic operation, so the returned document carries a
     * `previousStockState -> stockState` pair the database computed. See
     * `stock-state.pipeline.ts` for why that matters under concurrency.
     */
    const updated = await this.inventoryModel
      .findOneAndUpdate({ company, variant, location }, incrementQuantityPipeline(quantity), {
        upsert: true,
        returnDocument: 'after',
        session,
        // Mongoose 9 refuses an array update without this, so a pipeline
        // cannot be passed by accident where a plain update was meant.
        updatePipeline: true,
      })
      .exec();

    if (updated === null) {
      throw new AppException(
        ErrorCode.INVENTORY_NOT_FOUND,
        'The stock position could not be created.',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }

    this.assertWithinCapacity(updated.quantity);
    return updated;
  }

  /**
   * Removes stock, or refuses.
   *
   * THE CONCURRENCY-CRITICAL PRIMITIVE. The guard lives in the FILTER, so the
   * database decides whether there is enough — the code never reads a quantity,
   * decides, and then writes. Two concurrent requests for the last five units
   * therefore cannot both match, and no interleaving produces a negative
   * quantity.
   *
   * A `null` result means "not enough", and the stock is NOT clamped to zero:
   * silently shipping four when five were asked for would hide a real shortage.
   */
  private async applyDecrease(
    session: ClientSession,
    company: Types.ObjectId,
    variant: Types.ObjectId,
    location: InventoryLocation,
    quantity: number,
  ): Promise<InventoryDocument> {
    // The `$gte` guard stays in the FILTER — the pipeline changes how the
    // document is written, never how it is selected, so the oversell guard is
    // exactly as strong as it was.
    const updated = await this.inventoryModel
      .findOneAndUpdate(
        { company, variant, location, quantity: { $gte: quantity } },
        incrementQuantityPipeline(-quantity),
        { returnDocument: 'after', session, updatePipeline: true },
      )
      .exec();

    if (updated === null) {
      await this.throwInsufficientStock(session, company, variant, location, quantity);
    }

    // `throwInsufficientStock` always throws; this satisfies the type.
    return updated as InventoryDocument;
  }

  /**
   * Reports a shortage with the figure the caller needs to act on.
   *
   * Read inside the same transaction, so the number quoted is the one the
   * refusal was actually based on rather than whatever the position drifted to
   * afterwards.
   */
  private async throwInsufficientStock(
    session: ClientSession | null,
    company: Types.ObjectId,
    variant: Types.ObjectId,
    location: InventoryLocation,
    requested: number,
    /**
     * The line of a POST /inventory/transfers/batch request, whatever its line
     * count (see `TransferRequest.indexLines`), so the client can point at it.
     * Never set for POST /inventory/transfers, which keeps its original shape.
     */
    line?: { index: number; variantId: Types.ObjectId },
  ): Promise<never> {
    const position = await this.inventoryModel
      .findOne({ company, variant, location })
      .session(session)
      .exec();

    const available = position?.quantity ?? 0;

    throw new AppException(
      ErrorCode.INSUFFICIENT_STOCK,
      `Only ${String(available)} available at ${INVENTORY_LOCATION_LABEL[location]}.`,
      HttpStatus.CONFLICT,
      [
        {
          field: 'quantity',
          constraints: [
            `requested ${String(requested)}`,
            `available ${String(available)}`,
            `location ${location}`,
            ...(line === undefined
              ? []
              : [`line ${String(line.index)}`, `variant ${line.variantId.toString()}`]),
          ],
        },
      ],
    );
  }

  private assertWithinCapacity(quantity: number): void {
    if (quantity > MAX_INVENTORY_QUANTITY) {
      throw new AppException(
        ErrorCode.INSUFFICIENT_STOCK,
        CAPACITY_MESSAGE,
        HttpStatus.CONFLICT,
      );
    }
  }

  private async readPosition(
    session: ClientSession,
    company: Types.ObjectId,
    variant: Types.ObjectId,
    location: InventoryLocation,
  ): Promise<InventoryDocument | null> {
    return this.inventoryModel
      .findOne({ company, variant, location })
      .session(session)
      .exec();
  }

  /**
   * Resolves the variant SCOPED TO THE CALLER'S COMPANY.
   *
   * This is where cross-tenant stock movement is stopped: a variant id from
   * another company is simply not found here, whatever the client claimed, so
   * the operation never reaches the inventory collection. It reads as "not
   * found" rather than "forbidden" because distinguishing them would confirm
   * that another tenant holds that id.
   */
  private async resolveVariant(
    context: CompanyContext,
    variantId: string,
    session?: ClientSession,
    allowInactive = false,
  ): Promise<ProductVariantDocument> {
    if (!Types.ObjectId.isValid(variantId)) {
      throw new AppException(
        ErrorCode.VARIANT_NOT_FOUND,
        VARIANT_NOT_FOUND_MESSAGE,
        HttpStatus.NOT_FOUND,
      );
    }

    const query = this.variantModel.findOne({
      _id: new Types.ObjectId(variantId),
      company: new Types.ObjectId(context.id),
    });
    // Read inside the caller's transaction when there is one, so the check and
    // the write it guards see the same snapshot.
    if (session !== undefined) query.session(session);
    const variant = await query.exec();

    if (variant === null) {
      throw new AppException(
        ErrorCode.VARIANT_NOT_FOUND,
        VARIANT_NOT_FOUND_MESSAGE,
        HttpStatus.NOT_FOUND,
      );
    }

    if (!variant.isActive && !allowInactive) {
      // Retired variants keep their history and their existing stock; they just
      // stop accepting new movements. Correcting an old position is still
      // possible through an adjustment, which is the point of the distinction.
      throw new AppException(
        ErrorCode.VARIANT_INACTIVE,
        VARIANT_INACTIVE_MESSAGE,
        HttpStatus.CONFLICT,
      );
    }

    return variant;
  }

  /**
   * Looks for a previous operation under this key.
   *
   * Runs BEFORE the transaction, because a replay is a pure read and there is no
   * reason to open a transaction to discover that nothing needs doing. The race
   * — two identical requests neither of which can see the other — is settled by
   * the unique index inside `commit`.
   *
   * Returns `null` when the key is unused. Throws when it was used for something
   * else, which is the section 18 requirement: a key identifies ONE operation,
   * and reusing it for another is a client bug worth surfacing rather than
   * quietly obeying.
   */
  private async findReplay(
    context: CompanyContext,
    idempotencyKey: string,
    digest: string,
  ): Promise<StockOperationOutcome | null> {
    const existing = await this.movementModel
      .find({ company: new Types.ObjectId(context.id), idempotencyKey })
      .sort({ createdAt: 1, _id: 1 })
      .exec();

    if (existing.length === 0) {
      return null;
    }

    const mismatch = existing.some((movement) => movement.requestFingerprint !== digest);
    if (mismatch) {
      throw new AppException(
        ErrorCode.IDEMPOTENCY_KEY_REUSED,
        KEY_REUSED_MESSAGE,
        HttpStatus.CONFLICT,
      );
    }

    // The CURRENT positions, not the historical ones. A client that has just
    // retried needs to know what is true now; the original entries below say
    // what the operation did.
    const locations = [
      ...new Set(existing.map((movement) => movement.location)),
    ];
    const inventory = await this.inventoryModel
      .find({
        company: existing[0]!.company,
        variant: existing[0]!.variant,
        location: { $in: locations },
      })
      .exec();

    return { inventory, movements: existing, replayed: true };
  }

  /**
   * A previous opening-stock request under this key, or `null`.
   *
   * The first line's movement carries the client's key, so that is where the
   * key is looked up; a mismatching fingerprint there (another opening stock,
   * or a stock-in that spent the key) is the reuse conflict. The other lines
   * are found by the keys `openingStockLineKey` derives, and returned in line
   * order, with the CURRENT positions, as every replay is.
   */
  private async findOpeningStockReplay(
    context: CompanyContext,
    dto: OpeningStockDto,
    digest: string,
  ): Promise<StockOperationOutcome | null> {
    const company = new Types.ObjectId(context.id);
    const spent = await this.movementModel
      .find({ company, idempotencyKey: dto.idempotencyKey })
      .exec();

    if (spent.length === 0) {
      return null;
    }
    if (spent.some((movement) => movement.requestFingerprint !== digest)) {
      throw new AppException(
        ErrorCode.IDEMPOTENCY_KEY_REUSED,
        KEY_REUSED_MESSAGE,
        HttpStatus.CONFLICT,
      );
    }

    const keys = dto.lines.map((_, index) => openingStockLineKey(dto.idempotencyKey, index));
    const found = await this.movementModel
      .find({ company, idempotencyKey: { $in: keys }, type: MovementType.ADJUSTMENT })
      .exec();
    const byKey = new Map(found.map((movement) => [movement.idempotencyKey, movement]));
    const movements = keys.flatMap((key) => {
      const movement = byKey.get(key);
      return movement === undefined ? [] : [movement];
    });

    const positions = await this.inventoryModel
      .find({
        company,
        $or: dto.lines.map((line) => ({
          variant: new Types.ObjectId(line.variant),
          location: line.location,
        })),
      })
      .exec();
    const bySlot = new Map(
      positions.map((position) => [
        `${position.variant.toString()}@${position.location}`,
        position,
      ]),
    );
    const inventory = dto.lines.flatMap((line) => {
      const position = bySlot.get(`${line.variant}@${line.location}`);
      return position === undefined ? [] : [position];
    });

    return { inventory, movements, replayed: true };
  }

  /**
   * Refuses a key already spent on a transfer. For the operations that are not
   * one, called once `findReplay` has found nothing.
   *
   * `findReplay` reads the LEDGER by the client's key, and a multi-line
   * transfer's legs are not written under it — each line carries a derived
   * `trf_` key — so only the transfer record remembers the key was used.
   * Without this, a stock-in or an adjustment would take such a key as new.
   *
   * Deliberately NOT inside `findReplay`: `findTransferReplay` falls back to it
   * after reading the record, and an identical batch committing between those
   * two reads would then be refused as reuse instead of replayed.
   */
  private async assertKeyNotSpentOnTransfer(
    context: CompanyContext,
    idempotencyKey: string,
  ): Promise<void> {
    const spent = await this.transferModel
      .exists({ company: new Types.ObjectId(context.id), idempotencyKey })
      .exec();

    if (spent !== null) {
      throw new AppException(
        ErrorCode.IDEMPOTENCY_KEY_REUSED,
        KEY_REUSED_MESSAGE,
        HttpStatus.CONFLICT,
      );
    }
  }

  /**
   * Runs the operation in a transaction, turning a lost idempotency race into a
   * replay.
   *
   * The duplicate-key error can only come from the unique index on
   * `(company, idempotencyKey, type)`, which means another request committed
   * this exact operation while this one was in flight. That is not a failure —
   * it is idempotency working — so the winner's result is read back and
   * returned. If the fingerprints turn out to differ, `findReplay` raises the
   * reuse conflict instead.
   */
  private async commit(
    context: CompanyContext,
    idempotencyKey: string,
    digest: string,
    work: (
      session: ClientSession,
    ) => Promise<{ inventory: InventoryDocument[]; movements: InventoryMovementDocument[] }>,
  ): Promise<StockOperationOutcome> {
    try {
      const result = await this.transactions.run(work);
      return { ...result, replayed: false };
    } catch (error: unknown) {
      if (!isDuplicateKeyError(error)) {
        throw error;
      }

      // The re-read is scoped to the CALLER'S company, like every other read
      // here. Two tenants may legitimately choose the same key, and resolving
      // the company from whichever document happened to match would let one
      // company's retry replay the other's operation.
      const replay = await this.findReplay(context, idempotencyKey, digest);
      if (replay === null) {
        // The duplicate came from some other unique index, not idempotency.
        throw error;
      }
      return replay;
    }
  }

  private async insertMovement(
    session: ClientSession,
    fields: {
      company: Types.ObjectId;
      variant: Types.ObjectId;
      type: MovementType;
      quantity: number;
      location: InventoryLocation;
      counterpartLocation?: InventoryLocation;
      inventoryBefore: number;
      inventoryAfter: number;
      idempotencyKey: string;
      requestFingerprint: string;
      reason?: string | undefined;
      performedBy: Types.ObjectId;
      referenceType?: MovementReferenceType | undefined;
      referenceId?: Types.ObjectId | undefined;
      unitCostPaise?: number | undefined;
      /**
       * Pre-minted by the caller, so a document that must REFERENCE this
       * movement can be written before the movement itself exists. Phase 6's
       * purchase receipt does exactly that: inserting it first is what makes its
       * unique idempotency key abort a duplicate delivery before any stock moves.
       */
      _id?: Types.ObjectId | undefined;
    },
  ): Promise<InventoryMovementDocument> {
    const [created] = await this.movementModel.create(
      [
        {
          ...(fields._id === undefined ? {} : { _id: fields._id }),
          company: fields.company,
          variant: fields.variant,
          type: fields.type,
          quantity: fields.quantity,
          location: fields.location,
          ...(fields.counterpartLocation === undefined
            ? {}
            : { counterpartLocation: fields.counterpartLocation }),
          inventoryBefore: fields.inventoryBefore,
          inventoryAfter: fields.inventoryAfter,
          idempotencyKey: fields.idempotencyKey,
          requestFingerprint: fields.requestFingerprint,
          ...(fields.reason === undefined ? {} : { reason: fields.reason }),
          performedBy: fields.performedBy,
          // Omitted rather than stored as null when absent: hand-driven work has
          // no source document, and the ABSENCE is what says so. (A transfer is
          // the exception: its legs reference their transfer record, TRANSFER.)
          ...(fields.referenceType === undefined ? {} : { referenceType: fields.referenceType }),
          ...(fields.referenceId === undefined ? {} : { referenceId: fields.referenceId }),
          ...(fields.unitCostPaise === undefined ? {} : { unitCostPaise: fields.unitCostPaise }),
        },
      ],
      { session },
    );

    if (created === undefined) {
      throw new AppException(
        ErrorCode.INTERNAL_SERVER_ERROR,
        'The movement could not be recorded.',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }

    return created;
  }
}
