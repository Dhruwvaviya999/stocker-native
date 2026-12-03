import { HttpStatus, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import {
  AppException,
  ErrorCode,
  containsIgnoreCase,
  paginate,
  type PaginatedResult,
} from '@/common';
import type { CompanyContext } from '@/modules/authz/authz.types';

import type { AuditQueryDto } from './dto/audit-request.dto';
import { toAuditLogView, type AuditLogView } from './dto/audit-response.dto';
import { AuditLog, type AuditLogDocument } from './schemas/audit-log.schema';

const NOT_FOUND_MESSAGE = 'Audit event not found.';
const DATE_RANGE_MESSAGE = 'The "from" date must not be after the "to" date.';

/**
 * The one sort this feed offers, and its tiebreaker.
 *
 * Newest first, because an audit screen is opened to see what just happened.
 * There is no `?sort=` — an audit trail read in any other order is a report, and
 * offering four orders would mean four indexes on a collection that grows
 * without bound.
 *
 * `_id` is not decoration. Audit records are written in bursts — a multi-line
 * receipt commits several within the same millisecond — so `createdAt` alone
 * leaves ties, and a paginated list over ties shows one row twice and skips
 * another. The tiebreaker has to be IN THE INDEX to be free; see the index
 * block in `audit-log.schema.ts`.
 */
const SORT = { createdAt: -1, _id: -1 } as const;

/**
 * Reads the audit trail. READ-ONLY, and there is no counterpart to
 * `AuditService.record` here — nothing in this file writes, updates or deletes.
 *
 * Every method takes a verified {@link CompanyContext} and filters on it. That
 * is not a convention, it is the tenant boundary: `company` is the first key of
 * every index on this collection precisely so that a query without it would be
 * both wrong and slow.
 */
@Injectable()
export class AuditQueryService {
  constructor(
    @InjectModel(AuditLog.name)
    private readonly auditModel: Model<AuditLogDocument>,
  ) {}

  async list(
    context: CompanyContext,
    query: AuditQueryDto,
  ): Promise<PaginatedResult<AuditLogView>> {
    const filter = this.buildFilter(context, query);

    const [documents, total] = await Promise.all([
      this.auditModel.find(filter).sort(SORT).skip(query.skip).limit(query.limit).exec(),
      this.auditModel.countDocuments(filter).exec(),
    ]);

    return paginate(documents.map(toAuditLogView), total, query);
  }

  /**
   * One event by id, scoped to the caller's company.
   *
   * A record belonging to another company answers 404, not 403. The difference
   * matters: 403 confirms the id exists somewhere, which is a small disclosure
   * an audit endpoint should not make — an attacker enumerating ids would learn
   * which ones are real. The same reasoning applies to a malformed id, which
   * therefore takes the same path rather than a 400.
   */
  async findById(context: CompanyContext, auditId: string): Promise<AuditLogView> {
    if (!Types.ObjectId.isValid(auditId)) {
      throw new AppException(ErrorCode.NOT_FOUND, NOT_FOUND_MESSAGE, HttpStatus.NOT_FOUND);
    }

    const document = await this.auditModel
      .findOne({
        _id: new Types.ObjectId(auditId),
        // The company clause is on the QUERY, not checked after the read. A
        // findById followed by an `if` is one early return away from a leak.
        company: new Types.ObjectId(context.id),
      })
      .exec();

    if (document === null) {
      throw new AppException(ErrorCode.NOT_FOUND, NOT_FOUND_MESSAGE, HttpStatus.NOT_FOUND);
    }

    return toAuditLogView(document);
  }

  /**
   * Assembles the filter FIELD BY FIELD from validated DTO properties.
   *
   * Never a spread of the query object. A value arriving as `{"$ne": null}` and
   * spread into a filter stops meaning "match this" and starts meaning "match
   * everything" — on a tenant-scoped collection that is how one company's query
   * returns another's rows. See `common/query-safety.ts`.
   */
  private buildFilter(context: CompanyContext, query: AuditQueryDto): Record<string, unknown> {
    const filter: Record<string, unknown> = { company: new Types.ObjectId(context.id) };

    if (query.action !== undefined) filter['action'] = query.action;
    if (query.targetType !== undefined) filter['targetType'] = query.targetType;

    if (query.actor !== undefined && Types.ObjectId.isValid(query.actor)) {
      filter['actor'] = new Types.ObjectId(query.actor);
    }

    const range = this.buildDateRange(query);
    if (range !== null) filter['createdAt'] = range;

    /*
     * An ESCAPED substring of the summary, and nothing else.
     *
     * `containsIgnoreCase` turns the term into a literal, which is what stops
     * `.*` from matching the whole collection and `(a+)+$` from being a
     * catastrophic-backtracking denial of service against the database. The DTO
     * has already capped its length.
     */
    const search = containsIgnoreCase(query.search);
    if (search !== null) filter['summary'] = search;

    return filter;
  }

  private buildDateRange(query: AuditQueryDto): Record<string, Date> | null {
    const from = query.from === undefined ? null : new Date(query.from);
    const to = query.to === undefined ? null : new Date(query.to);

    if (from !== null && to !== null && from.getTime() > to.getTime()) {
      // Refused rather than answered with an empty page: an empty page reads as
      // "nothing happened", which is a different claim and a false one.
      throw new AppException(
        ErrorCode.VALIDATION_ERROR,
        DATE_RANGE_MESSAGE,
        HttpStatus.BAD_REQUEST,
      );
    }

    if (from === null && to === null) return null;

    const range: Record<string, Date> = {};
    if (from !== null) range['$gte'] = from;
    if (to !== null) range['$lte'] = to;
    return range;
  }
}
