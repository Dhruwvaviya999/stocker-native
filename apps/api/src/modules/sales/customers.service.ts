import { HttpStatus, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types, type ClientSession, type QueryFilter } from 'mongoose';

import {
  AppException,
  ErrorCode,
  containsIgnoreCase,
  paginate,
  type PaginatedResult,
} from '@/common';
import {
  AuditService,
  auditText,
  fieldsChanged,
  type AuditActor,
} from '@/modules/audit/audit.service';
import { AuditAction } from '@/modules/audit/enums/audit-action.enum';
import { AuditTargetType } from '@/modules/audit/enums/audit-target.enum';
import type { CompanyContext } from '@/modules/authz/authz.types';

import type { CreateCustomerDto, CustomerQueryDto, UpdateCustomerDto } from './dto/sales-request.dto';
import { CustomerSort } from './dto/sales-request.dto';
import { Customer, type CustomerDocument } from './schemas/customer.schema';

const NOT_FOUND_MESSAGE = 'Customer not found.';
const INACTIVE_MESSAGE = 'This customer is inactive. Reactivate them before making a new sale.';

/** Sort vocabulary, resolved through this map and never from raw input. */
const SORT_SPECS: Readonly<Record<CustomerSort, Record<string, 1 | -1>>> = {
  // By `nameLower`, so "abbas" and "Abbas" sort together rather than the
  // uppercase names forming their own block ahead of the lowercase ones.
  [CustomerSort.NAME_ASC]: { nameLower: 1 },
  [CustomerSort.NAME_DESC]: { nameLower: -1 },
  [CustomerSort.NEWEST]: { createdAt: -1 },
  [CustomerSort.OLDEST]: { createdAt: 1 },
};

/**
 * The people this company sells to.
 *
 * TENANT-SCOPED THROUGHOUT. Every method takes a verified `CompanyContext` and
 * every query filters on it, so a customer id from another company is simply not
 * found — there is no path that reads one company's customer into another's
 * request.
 *
 * NOTHING IS EVER DELETED. `setStatus(false)` is what `DELETE /customers/:id`
 * does, because a customer named on last year's sale has to keep resolving.
 *
 * NO DUPLICATE CHECK, deliberately — see `Customer`. Two people share a name,
 * and a family shares a phone.
 *
 * @see docs/sales.md
 */
@Injectable()
export class CustomersService {
  constructor(
    @InjectModel(Customer.name)
    private readonly customerModel: Model<CustomerDocument>,
    private readonly audit: AuditService,
  ) {}

  async create(
    context: CompanyContext,
    actor: AuditActor,
    dto: CreateCustomerDto,
  ): Promise<CustomerDocument> {
    const created = await this.customerModel.create({
      company: new Types.ObjectId(context.id),
      name: dto.name,
      // Maintained here rather than by a setter, so search and sort always agree
      // on what the normalised form is.
      nameLower: dto.name.toLowerCase(),
      ...(dto.phone === undefined ? {} : { phone: dto.phone }),
      ...(dto.email === undefined ? {} : { email: dto.email }),
      ...(dto.address === undefined ? {} : { address: dto.address }),
      ...(dto.notes === undefined ? {} : { notes: dto.notes }),
      isActive: true,
    });

    /*
     * ============ THE MOST CAREFUL METADATA IN THE APPLICATION ============
     * A customer record is almost entirely personal data — a name, a phone
     * number, an email address, a postal address and free-text notes about a
     * person. Section 27 and section 60 both point at this case specifically.
     *
     * So the record carries the ID and nothing else structured, and the summary
     * carries the name because a feed reading "Created customer" with no idea
     * who would be useless. The name is the minimum that makes the event
     * legible; every other field would make this collection a second, immutable,
     * differently-governed copy of the customer list.
     * =====================================================================
     */
    await this.audit.record(context, actor, {
      action: AuditAction.CUSTOMER_CREATED,
      targetType: AuditTargetType.CUSTOMER,
      targetId: created._id,
      summary: `Created customer ${auditText(created.name)}`,
      metadata: { customerId: created._id.toString() },
    });

    return created;
  }

  async list(
    context: CompanyContext,
    query: CustomerQueryDto,
  ): Promise<PaginatedResult<CustomerDocument>> {
    // Assembled field by field from validated properties. A request object
    // spread into a filter is how `{"$ne": null}` turns a tenant-scoped query
    // into a company-wide one — see `common/query-safety.ts`.
    const filter: QueryFilter<CustomerDocument> = {
      company: new Types.ObjectId(context.id),
    };

    const search = containsIgnoreCase(query.search);
    if (search !== null) {
      // Escaped by `containsIgnoreCase`, so a search for `.*` is a literal.
      filter.$or = [{ name: search }, { phone: search }, { email: search }];
    }

    if (query.isActive !== undefined) {
      filter.isActive = query.isActive;
    }

    const sort = SORT_SPECS[query.sort ?? CustomerSort.NAME_ASC];

    const [items, total] = await Promise.all([
      this.customerModel.find(filter).sort(sort).skip(query.skip).limit(query.limit).exec(),
      this.customerModel.countDocuments(filter).exec(),
    ]);

    return paginate(items, total, { page: query.page, limit: query.limit });
  }

  /**
   * Loads a customer, scoped to the caller's company.
   *
   * A customer belonging to another tenant reads as NOT FOUND rather than
   * forbidden, because distinguishing the two would confirm that some other
   * company holds that id.
   */
  async findByIdOrThrow(
    context: CompanyContext,
    customerId: string,
    session?: ClientSession,
  ): Promise<CustomerDocument> {
    if (!Types.ObjectId.isValid(customerId)) {
      throw new AppException(ErrorCode.CUSTOMER_NOT_FOUND, NOT_FOUND_MESSAGE, HttpStatus.NOT_FOUND);
    }

    // Company is part of the FILTER, not checked after loading: a
    // load-then-compare is one forgotten `if` away from a cross-tenant read.
    const query = this.customerModel.findOne({
      _id: new Types.ObjectId(customerId),
      company: new Types.ObjectId(context.id),
    });
    if (session !== undefined) query.session(session);

    const customer = await query.exec();

    if (customer === null) {
      throw new AppException(ErrorCode.CUSTOMER_NOT_FOUND, NOT_FOUND_MESSAGE, HttpStatus.NOT_FOUND);
    }

    return customer;
  }

  /**
   * Loads a customer who must be able to take a NEW sale.
   *
   * The active check is separate from the lookup so reading an existing sale's
   * inactive customer still works — history keeps resolving; only new
   * commitments are refused.
   */
  async findActiveOrThrow(
    context: CompanyContext,
    customerId: string,
    session?: ClientSession,
  ): Promise<CustomerDocument> {
    const customer = await this.findByIdOrThrow(context, customerId, session);

    if (!customer.isActive) {
      throw new AppException(ErrorCode.CUSTOMER_INACTIVE, INACTIVE_MESSAGE, HttpStatus.CONFLICT);
    }

    return customer;
  }

  async update(
    context: CompanyContext,
    actor: AuditActor,
    customerId: string,
    dto: UpdateCustomerDto,
  ): Promise<CustomerDocument> {
    const customer = await this.findByIdOrThrow(context, customerId);

    // Field NAMES only, and here that is not a size optimisation — it is the
    // difference between recording that somebody edited a phone number and
    // recording the phone number.
    const changed = fieldsChanged(dto, {
      name: customer.name,
      phone: customer.phone,
      email: customer.email,
      address: customer.address,
      notes: customer.notes,
    });

    if (dto.name !== undefined) {
      customer.name = dto.name;
      customer.nameLower = dto.name.toLowerCase();
    }

    // Assigned field by field rather than with `Object.assign(customer, dto)`,
    // so a property the DTO gains later cannot silently become writable here.
    if (dto.phone !== undefined) customer.phone = dto.phone;
    if (dto.email !== undefined) customer.email = dto.email;
    if (dto.address !== undefined) customer.address = dto.address;
    if (dto.notes !== undefined) customer.notes = dto.notes;

    await customer.save();

    if (changed.length > 0) {
      await this.audit.record(context, actor, {
        action: AuditAction.CUSTOMER_UPDATED,
        targetType: AuditTargetType.CUSTOMER,
        targetId: customer._id,
        summary: `Updated customer ${auditText(customer.name)}`,
        metadata: { changed, customerId: customer._id.toString() },
      });
    }

    return customer;
  }

  /** Deactivates or reactivates. The only thing `DELETE` does. */
  async setStatus(
    context: CompanyContext,
    actor: AuditActor,
    customerId: string,
    isActive: boolean,
  ): Promise<CustomerDocument> {
    const customer = await this.findByIdOrThrow(context, customerId);
    const previousActive = customer.isActive;

    customer.isActive = isActive;
    await customer.save();

    if (isActive !== previousActive) {
      await this.audit.record(context, actor, {
        action: isActive ? AuditAction.CUSTOMER_REACTIVATED : AuditAction.CUSTOMER_DEACTIVATED,
        targetType: AuditTargetType.CUSTOMER,
        targetId: customer._id,
        summary: `${isActive ? 'Reactivated' : 'Deactivated'} customer ${auditText(customer.name)}`,
        metadata: { customerId: customer._id.toString() },
      });
    }

    return customer;
  }

  /** Resolves a name/phone search to ids, for the sales list's customer search. */
  async idsMatching(
    company: Types.ObjectId,
    pattern: RegExp,
    limit: number,
  ): Promise<Types.ObjectId[]> {
    const found = await this.customerModel
      .find({ company, $or: [{ name: pattern }, { phone: pattern }] })
      .select({ _id: 1 })
      .limit(limit)
      .exec();

    return found.map((customer) => customer._id);
  }
}
