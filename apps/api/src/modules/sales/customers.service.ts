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
  ) {}

  async create(context: CompanyContext, dto: CreateCustomerDto): Promise<CustomerDocument> {
    return this.customerModel.create({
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
    customerId: string,
    dto: UpdateCustomerDto,
  ): Promise<CustomerDocument> {
    const customer = await this.findByIdOrThrow(context, customerId);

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

    return customer.save();
  }

  /** Deactivates or reactivates. The only thing `DELETE` does. */
  async setStatus(
    context: CompanyContext,
    customerId: string,
    isActive: boolean,
  ): Promise<CustomerDocument> {
    const customer = await this.findByIdOrThrow(context, customerId);
    customer.isActive = isActive;
    return customer.save();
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
