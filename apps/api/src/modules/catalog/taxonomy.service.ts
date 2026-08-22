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
  ) {}

  async create(
    context: CompanyContext,
    input: CreateTaxonomyInput,
  ): Promise<HydratedDocument<TRaw>> {
    const company = new Types.ObjectId(context.id);

    try {
      // Cast is unavoidable: Mongoose cannot see that TRaw's fields are exactly
      // the ones being written, because TRaw is only constrained structurally.
      return (await this.model.create({
        company,
        name: input.name,
        nameLower: input.name.toLowerCase(),
        ...(input.description === undefined ? {} : { description: input.description }),
        isActive: true,
      } as unknown as TRaw)) as unknown as HydratedDocument<TRaw>;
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
    id: string,
    input: UpdateTaxonomyInput,
  ): Promise<HydratedDocument<TRaw>> {
    const found = await this.findByIdOrThrow(context, id);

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
      return found;
    } catch (error: unknown) {
      // A rename onto a name another record already holds.
      if (isDuplicateKeyError(error)) {
        throw this.alreadyExists();
      }
      throw error;
    }
  }

  async setStatus(
    context: CompanyContext,
    id: string,
    isActive: boolean,
  ): Promise<HydratedDocument<TRaw>> {
    const found = await this.findByIdOrThrow(context, id);
    found.set('isActive', isActive);
    await found.save();
    return found;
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
