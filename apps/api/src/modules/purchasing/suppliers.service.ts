import { HttpStatus, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types, type ClientSession, type QueryFilter } from 'mongoose';

import { AppException, ErrorCode, containsIgnoreCase, paginate, type PaginatedResult } from '@/common';
import {
  AuditService,
  auditText,
  fieldsChanged,
  type AuditActor,
} from '@/modules/audit/audit.service';
import { AuditAction } from '@/modules/audit/enums/audit-action.enum';
import { AuditTargetType } from '@/modules/audit/enums/audit-target.enum';
import type { CompanyContext } from '@/modules/authz/authz.types';

import type {
  CreateSupplierDto,
  SupplierQueryDto,
  UpdateSupplierDto,
} from './dto/purchasing-request.dto';
import { SupplierSort } from './dto/purchasing-request.dto';
import { Supplier, type SupplierDocument } from './schemas/supplier.schema';

const DUPLICATE_KEY_ERROR_CODE = 11000;

const NOT_FOUND_MESSAGE = 'Supplier not found.';
const INACTIVE_MESSAGE =
  'This supplier is inactive. Reactivate it before placing a new order.';

/** Sort vocabulary, resolved through this map and never from raw input. */
const SORT_SPECS: Readonly<Record<SupplierSort, Record<string, 1 | -1>>> = {
  [SupplierSort.NAME_ASC]: { name: 1 },
  [SupplierSort.NAME_DESC]: { name: -1 },
  [SupplierSort.NEWEST]: { createdAt: -1 },
  [SupplierSort.OLDEST]: { createdAt: 1 },
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isDuplicateKeyError(value: unknown): boolean {
  return isRecord(value) && value['code'] === DUPLICATE_KEY_ERROR_CODE;
}

/**
 * The businesses a company buys from.
 *
 * TENANT-SCOPED THROUGHOUT. Every method takes a verified `CompanyContext` and
 * every query filters on it, so a supplier id belonging to another company is
 * simply not found — there is no code path that reads one company's supplier
 * into another's request.
 *
 * NOTHING IS EVER DELETED. `setStatus(false)` is what `DELETE /suppliers/:id`
 * does, because a supplier named on a two-year-old purchase order has to keep
 * resolving or that order becomes unreadable.
 *
 * @see docs/purchasing.md
 */
@Injectable()
export class SuppliersService {
  constructor(
    @InjectModel(Supplier.name)
    private readonly supplierModel: Model<SupplierDocument>,
    private readonly audit: AuditService,
  ) {}

  async create(
    context: CompanyContext,
    actor: AuditActor,
    dto: CreateSupplierDto,
  ): Promise<SupplierDocument> {
    const company = new Types.ObjectId(context.id);

    try {
      const created = await this.supplierModel.create({
        company,
        name: dto.name,
        // Maintained here rather than by a setter, so the unique index and the
        // duplicate check below always agree on what "the same name" means.
        nameLower: dto.name.toLowerCase(),
        ...(dto.contactPerson === undefined ? {} : { contactPerson: dto.contactPerson }),
        ...(dto.phone === undefined ? {} : { phone: dto.phone }),
        ...(dto.email === undefined ? {} : { email: dto.email }),
        ...(dto.address === undefined ? {} : { address: dto.address }),
        ...(dto.notes === undefined ? {} : { notes: dto.notes }),
        contacts: dto.contacts ?? [],
        isActive: true,
      });

      /*
       * ============ THE CONTACT DETAILS DO NOT COME WITH IT ============
       * A supplier carries a contact person, a phone number, an email, a
       * postal address and free-text notes. None of them are here, and section
       * 26 is explicit about why: an audit record needs to identify WHICH
       * supplier was created, not to hold a second copy of how to reach them.
       *
       * The id and the name do that. Everything else would make this collection
       * a duplicate address book with different access control and no way to
       * correct it — the records are immutable by design.
       * ================================================================
       */
      await this.audit.record(context, actor, {
        action: AuditAction.SUPPLIER_CREATED,
        targetType: AuditTargetType.SUPPLIER,
        targetId: created._id,
        summary: `Created supplier ${auditText(created.name)}`,
        metadata: { name: created.name },
      });

      return created;
    } catch (error: unknown) {
      // Caught rather than pre-checked: a `findOne` before the insert would
      // still leave a window in which a concurrent request created the same
      // name, so the unique index is the real guard and this only translates it.
      if (isDuplicateKeyError(error)) {
        throw new AppException(
          ErrorCode.SUPPLIER_ALREADY_EXISTS,
          `A supplier named "${dto.name}" already exists.`,
          HttpStatus.CONFLICT,
        );
      }
      throw error;
    }
  }

  async list(
    context: CompanyContext,
    query: SupplierQueryDto,
  ): Promise<PaginatedResult<SupplierDocument>> {
    // Assembled field by field from validated properties. A request object
    // spread into a filter is how `{"$ne": null}` turns a tenant-scoped query
    // into a company-wide one — see `common/query-safety.ts`.
    const filter: QueryFilter<SupplierDocument> = {
      company: new Types.ObjectId(context.id),
    };

    const search = containsIgnoreCase(query.search);
    if (search !== null) {
      // Escaped by `containsIgnoreCase`, so a search for `.*` is a literal.
      filter.$or = [{ name: search }, { contactPerson: search }, { phone: search }];
    }

    if (query.isActive !== undefined) {
      filter.isActive = query.isActive;
    }

    const sort = SORT_SPECS[query.sort ?? SupplierSort.NAME_ASC];

    const [items, total] = await Promise.all([
      this.supplierModel.find(filter).sort(sort).skip(query.skip).limit(query.limit).exec(),
      this.supplierModel.countDocuments(filter).exec(),
    ]);

    return paginate(items, total, { page: query.page, limit: query.limit });
  }

  /**
   * Loads a supplier, scoped to the caller's company.
   *
   * A supplier belonging to another tenant reads as NOT FOUND rather than
   * forbidden, because distinguishing the two would confirm that some other
   * company holds that id.
   */
  async findByIdOrThrow(
    context: CompanyContext,
    supplierId: string,
    session?: ClientSession,
  ): Promise<SupplierDocument> {
    if (!Types.ObjectId.isValid(supplierId)) {
      throw new AppException(ErrorCode.SUPPLIER_NOT_FOUND, NOT_FOUND_MESSAGE, HttpStatus.NOT_FOUND);
    }

    // Company is part of the FILTER, not checked after loading: a load-then-compare
    // is one forgotten `if` away from a cross-tenant read.
    const found = this.supplierModel.findOne({
      _id: new Types.ObjectId(supplierId),
      company: new Types.ObjectId(context.id),
    });
    if (session !== undefined) found.session(session);

    const supplier = await found.exec();

    if (supplier === null) {
      throw new AppException(ErrorCode.SUPPLIER_NOT_FOUND, NOT_FOUND_MESSAGE, HttpStatus.NOT_FOUND);
    }

    return supplier;
  }

  /**
   * Loads a supplier that must be able to take a NEW order.
   *
   * The active check is separate from the lookup so that reading an existing
   * order's inactive supplier still works — history keeps resolving; only new
   * commitments are refused.
   */
  async findActiveOrThrow(
    context: CompanyContext,
    supplierId: string,
    session?: ClientSession,
  ): Promise<SupplierDocument> {
    const supplier = await this.findByIdOrThrow(context, supplierId, session);

    if (!supplier.isActive) {
      throw new AppException(
        ErrorCode.SUPPLIER_INACTIVE,
        INACTIVE_MESSAGE,
        HttpStatus.CONFLICT,
      );
    }

    return supplier;
  }

  async update(
    context: CompanyContext,
    actor: AuditActor,
    supplierId: string,
    dto: UpdateSupplierDto,
  ): Promise<SupplierDocument> {
    const supplier = await this.findByIdOrThrow(context, supplierId);

    // Field NAMES only. "The phone number was changed" is the auditable fact;
    // the number itself is contact data that belongs on the supplier record and
    // nowhere else. Section 26 and section 60.
    const changed = fieldsChanged(dto, {
      name: supplier.name,
      contactPerson: supplier.contactPerson,
      phone: supplier.phone,
      email: supplier.email,
      address: supplier.address,
      notes: supplier.notes,
    });

    if (dto.name !== undefined) {
      supplier.name = dto.name;
      supplier.nameLower = dto.name.toLowerCase();
    }

    // Assigned field by field rather than with `Object.assign(supplier, dto)`,
    // so a property the DTO gains later cannot silently become writable here.
    if (dto.contactPerson !== undefined) supplier.contactPerson = dto.contactPerson;
    if (dto.phone !== undefined) supplier.phone = dto.phone;
    if (dto.email !== undefined) supplier.email = dto.email;
    if (dto.address !== undefined) supplier.address = dto.address;
    if (dto.notes !== undefined) supplier.notes = dto.notes;
    if (dto.contacts !== undefined) supplier.contacts = dto.contacts;

    try {
      await supplier.save();
    } catch (error: unknown) {
      if (isDuplicateKeyError(error)) {
        throw new AppException(
          ErrorCode.SUPPLIER_ALREADY_EXISTS,
          `A supplier named "${dto.name ?? supplier.name}" already exists.`,
          HttpStatus.CONFLICT,
        );
      }
      throw error;
    }

    if (changed.length > 0) {
      await this.audit.record(context, actor, {
        action: AuditAction.SUPPLIER_UPDATED,
        targetType: AuditTargetType.SUPPLIER,
        targetId: supplier._id,
        summary: `Updated supplier ${auditText(supplier.name)}`,
        metadata: { changed, name: supplier.name },
      });
    }

    return supplier;
  }

  /** Deactivates or reactivates. The only thing `DELETE` does. */
  async setStatus(
    context: CompanyContext,
    actor: AuditActor,
    supplierId: string,
    isActive: boolean,
  ): Promise<SupplierDocument> {
    const supplier = await this.findByIdOrThrow(context, supplierId);
    const previousActive = supplier.isActive;

    supplier.isActive = isActive;
    await supplier.save();

    if (isActive !== previousActive) {
      await this.audit.record(context, actor, {
        action: isActive ? AuditAction.SUPPLIER_REACTIVATED : AuditAction.SUPPLIER_DEACTIVATED,
        targetType: AuditTargetType.SUPPLIER,
        targetId: supplier._id,
        summary: `${isActive ? 'Reactivated' : 'Deactivated'} supplier ${auditText(supplier.name)}`,
        metadata: { name: supplier.name },
      });
    }

    return supplier;
  }
}
