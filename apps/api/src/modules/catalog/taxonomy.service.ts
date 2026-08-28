import { HttpStatus } from '@nestjs/common';
import type { QueryFilter, HydratedDocument, Model } from 'mongoose';
import { Types } from 'mongoose';

import {
  AppException,
  containsIgnoreCase,
  ErrorCode,
  paginate,
  resolveSortField,
  type PaginatedResult,
} from '@/common';
import { AuditService, auditText, type AuditActor } from '@/modules/audit/audit.service';
import type { AuditAction } from '@/modules/audit/enums/audit-action.enum';
import type { AuditTargetType } from '@/modules/audit/enums/audit-target.enum';
import type { CompanyContext } from '@/modules/authz/authz.types';

import type { CatalogTaxonomyQueryDto } from './dto/catalog-request.dto';

const DUPLICATE_KEY_ERROR_CODE = 11000;

/**
 * The fields a taxonomy collection has. Category and Brand both satisfy this
 * structurally, which is what lets one service body serve both.
 */
export interface TaxonomyFields {
  company: Types.ObjectId;
  name: string;
  nameLower: string;
  description?: string;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface TaxonomyErrorCodes {
  notFound: ErrorCode;
  alreadyExists: ErrorCode;
  inactive: ErrorCode;
}

export interface TaxonomyLabels {
  /** Capitalised singular, used verbatim in messages: "Category not found." */
  singular: string;
}

/**
 * The four audit actions and the target type for one taxonomy.
 *
 * Supplied by the subclass rather than derived from the label, because an
 * action name is a wire contract and deriving `CATEGORY_CREATED` from the
 * string "Category" would make renaming a message a breaking change to the
 * audit vocabulary. The subclass names its own actions; the shared body below
 * knows only that it has four of them.
 */
export interface TaxonomyAuditActions {
  targetType: AuditTargetType;
  created: AuditAction;
  updated: AuditAction;
  deactivated: AuditAction;
  reactivated: AuditAction;
}

export interface CreateTaxonomyInput {
  name: string;
  description?: string;
}

export interface UpdateTaxonomyInput {
  name?: string;
  description?: string;
  isActive?: boolean;
}

/** Allowlisted sort fields — a requested value is looked up, never interpolated. */
const SORT_FIELDS = {
  name: 'name',
  newest: 'createdAt',
} as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isDuplicateKeyError(value: unknown): boolean {
  return isRecord(value) && value['code'] === DUPLICATE_KEY_ERROR_CODE;
}

/**
 * Shared implementation for the catalog's two flat, company-scoped taxonomies:
 * categories and brands.
 *
 * They are genuinely the same thing — a named, describable, deactivatable label
 * that products are filed under — with the same invariants and the same query
 * patterns. Writing the body twice would mean fixing every bug twice, so the
 * duplication is factored out here and the two subclasses supply only what
 * actually differs: their model, their error codes and their noun.
 *
 * TENANT SCOPING: every method takes a verified {@link CompanyContext} and
 * filters on it. There is no method that accepts a bare company id, so a caller
 * cannot reach another tenant's taxonomy even by mistake. See `docs/tenancy.md`.
 */
export abstract class TaxonomyService<TRaw extends TaxonomyFields> {
  protected constructor(
    protected readonly model: Model<TRaw>,
    private readonly labels: TaxonomyLabels,
    private readonly codes: TaxonomyErrorCodes,
    private readonly audit: AuditService,
    private readonly auditActions: TaxonomyAuditActions,
  ) {}

  async create(
    context: CompanyContext,
    actor: AuditActor,
    input: CreateTaxonomyInput,
  ): Promise<HydratedDocument<TRaw>> {
    const company = new Types.ObjectId(context.id);

    try {
      // Cast is unavoidable: Mongoose cannot see that TRaw's fields are exactly
      // the ones being written, because TRaw is only constrained structurally.
      const created = (await this.model.create({
        company,
        name: input.name,
        nameLower: input.name.toLowerCase(),
        ...(input.description === undefined ? {} : { description: input.description }),
        isActive: true,
      } as unknown as TRaw)) as unknown as HydratedDocument<TRaw>;

      // Inside the `try`, but AFTER the create — so a duplicate-name conflict
      // below leaves no record of a creation that did not happen. The audit
      // write cannot itself throw; see `AuditService.record`.
      await this.audit.record(context, actor, {
        action: this.auditActions.created,
        targetType: this.auditActions.targetType,
        targetId: created._id as unknown as Types.ObjectId,
        summary: `Created ${this.labels.singular.toLowerCase()} ${auditText(input.name)}`,
        metadata: { name: input.name },
      });

      return created;
    } catch (error: unknown) {
      // The unique index is the authority. Two concurrent creations of the same
      // name both pass any pre-check, and exactly one lands here — which is why
      // there is no pre-check at all.
      if (isDuplicateKeyError(error)) {
        throw this.alreadyExists();
      }
      throw error;
    }
  }

  async list(
    context: CompanyContext,
    query: CatalogTaxonomyQueryDto,
  ): Promise<PaginatedResult<HydratedDocument<TRaw>>> {
    const filter = this.buildFilter(context, query);
    const sortField = resolveSortField(query.sort, SORT_FIELDS, 'name');
    const direction = query.order === 'desc' ? -1 : 1;

    const [items, total] = await Promise.all([
      this.model
        .find(filter)
        .sort({ [sortField]: direction })
        .skip(query.skip)
        .limit(query.limit)
        .exec(),
      this.model.countDocuments(filter).exec(),
    ]);

    return paginate(items as HydratedDocument<TRaw>[], total, query);
  }

  /**
   * Loads one record, SCOPED TO THE COMPANY IN CONTEXT.
   *
   * The company filter is the point: an id belonging to another tenant simply
   * does not match, so it reads as "not found here" rather than reaching across
   * the boundary — and the caller learns nothing about whether it exists
   * elsewhere.
   */
  async findByIdOrThrow(
    context: CompanyContext,
    id: string,
  ): Promise<HydratedDocument<TRaw>> {
    if (!Types.ObjectId.isValid(id)) {
      throw this.notFound();
    }

    const found = await this.model
      .findOne({ _id: new Types.ObjectId(id), company: new Types.ObjectId(context.id) } as QueryFilter<TRaw>)
      .exec();

    if (found === null) {
      throw this.notFound();
    }
    return found as HydratedDocument<TRaw>;
  }

  /**
   * Resolves a reference supplied when creating or updating a product.
   *
   * The one place that insists the target be ACTIVE: filing a new product under
   * a retired category would undo the retirement. Existing products keep their
   * reference — deactivation is not deletion.
   */
  async findActiveOrThrow(
    context: CompanyContext,
    id: string,
  ): Promise<HydratedDocument<TRaw>> {
    const found = await this.findByIdOrThrow(context, id);
    if (!found.isActive) {
      throw new AppException(
        this.codes.inactive,
        `${this.labels.singular} is inactive and cannot be assigned.`,
        HttpStatus.CONFLICT,
      );
    }
    return found;
  }

  async update(
    context: CompanyContext,
    actor: AuditActor,
    id: string,
    input: UpdateTaxonomyInput,
  ): Promise<HydratedDocument<TRaw>> {
    const found = await this.findByIdOrThrow(context, id);

    /*
     * The CHANGED FIELD NAMES, not their values — section 25.
     *
     * "name and description were changed" is what an investigator needs; the
     * old description is a paragraph somebody wrote, and copying every version
     * of it into the audit collection would turn a trail into a second document
     * store. The current values live on the record itself.
     */
    const changed: string[] = [];
    if (input.name !== undefined && input.name !== found.get('name')) changed.push('name');
    if (
      input.description !== undefined &&
      input.description !== (found.get('description') as string | undefined)
    ) {
      changed.push('description');
    }
    const previousActive = found.get('isActive') as boolean;

    if (input.name !== undefined) {
      found.set('name', input.name);
      found.set('nameLower', input.name.toLowerCase());
    }
    if (input.description !== undefined) {
      found.set('description', input.description);
    }
    if (input.isActive !== undefined) {
      found.set('isActive', input.isActive);
    }

    try {
      await found.save();
    } catch (error: unknown) {
      // A rename onto a name another record already holds.
      if (isDuplicateKeyError(error)) {
        throw this.alreadyExists();
      }
      throw error;
    }

    const label = auditText(found.get('name') as string);

    if (changed.length > 0) {
      await this.audit.record(context, actor, {
        action: this.auditActions.updated,
        targetType: this.auditActions.targetType,
        targetId: found._id as unknown as Types.ObjectId,
        summary: `Updated ${this.labels.singular.toLowerCase()} ${label}`,
        metadata: { changed, name: found.get('name') as string },
      });
    }

    /*
     * A status flip through `update` is the same event as one through
     * `setStatus`, so it gets the same action — the audit vocabulary describes
     * what happened to the catalog, not which endpoint was used.
     */
    if (input.isActive !== undefined && input.isActive !== previousActive) {
      await this.recordStatus(context, actor, found, input.isActive);
    }

    return found;
  }

  async setStatus(
    context: CompanyContext,
    actor: AuditActor,
    id: string,
    isActive: boolean,
  ): Promise<HydratedDocument<TRaw>> {
    const found = await this.findByIdOrThrow(context, id);
    const previousActive = found.get('isActive') as boolean;

    found.set('isActive', isActive);
    await found.save();

    // Nothing recorded when nothing changed: re-deactivating something already
    // inactive is a request that did nothing, and section 68 keeps the trail
    // clear of events that answer no question.
    if (isActive !== previousActive) {
      await this.recordStatus(context, actor, found, isActive);
    }

    return found;
  }

  private async recordStatus(
    context: CompanyContext,
    actor: AuditActor,
    document: HydratedDocument<TRaw>,
    isActive: boolean,
  ): Promise<void> {
    const noun = this.labels.singular.toLowerCase();
    await this.audit.record(context, actor, {
      action: isActive ? this.auditActions.reactivated : this.auditActions.deactivated,
      targetType: this.auditActions.targetType,
      targetId: document._id as unknown as Types.ObjectId,
      summary: `${isActive ? 'Reactivated' : 'Deactivated'} ${noun} ${auditText(
        document.get('name') as string,
      )}`,
      metadata: { name: document.get('name') as string },
    });
  }

  /**
   * Assembles the list filter FIELD BY FIELD from validated DTO properties.
   *
   * Never a spread of the request object: a value arriving as `{ "$ne": null }`
   * and spread into a filter stops meaning "match this" and starts meaning
   * "match everything". See `common/query-safety.ts`.
   */
  private buildFilter(
    context: CompanyContext,
    query: CatalogTaxonomyQueryDto,
  ): QueryFilter<TRaw> {
    const filter: Record<string, unknown> = { company: new Types.ObjectId(context.id) };

    const search = containsIgnoreCase(query.search);
    if (search !== null) {
      filter['name'] = search;
    }
    if (query.isActive !== undefined) {
      filter['isActive'] = query.isActive;
    }

    return filter as QueryFilter<TRaw>;
  }

  private notFound(): AppException {
    return new AppException(
      this.codes.notFound,
      `${this.labels.singular} not found.`,
      HttpStatus.NOT_FOUND,
    );
  }

  private alreadyExists(): AppException {
    return new AppException(
      this.codes.alreadyExists,
      `A ${this.labels.singular.toLowerCase()} with this name already exists.`,
      HttpStatus.CONFLICT,
    );
  }
}
