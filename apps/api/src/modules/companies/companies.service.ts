import { HttpStatus, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import { AppException, ErrorCode } from '@/common';
import { AuditService, auditText } from '@/modules/audit/audit.service';
import { AuditAction } from '@/modules/audit/enums/audit-action.enum';
import { AuditTargetType } from '@/modules/audit/enums/audit-target.enum';
import type { CompanyContext } from '@/modules/authz/authz.types';
import { type AuthUser, toAuthUser } from '@/modules/users/dto/auth-user.dto';

import { CompanyUsersService, type CreatedCompanyUser } from './company-users.service';
import {
  type CompanyMembershipView,
  type CompanyView,
  type CreatedCompanyView,
  toCompanyMemberView,
  toCompanyMembershipView,
  toCompanyView,
} from './dto/company-response.dto';
import type { CreateCompanyDto, UpdateCompanyDto } from './dto/company-request.dto';
import { CompanyRole } from './enums/company-role.enum';
import {
  CompanyMembership,
  type CompanyMembershipDocument,
  normalizeUsername,
} from './schemas/company-membership.schema';
import { Company, type CompanyDocument, normalizeCompanyCode } from './schemas/company.schema';

const DUPLICATE_KEY_ERROR_CODE = 11000;

const COMPANY_NOT_FOUND_MESSAGE = 'Company not found.';
const CODE_EXISTS_MESSAGE = 'A company with this code already exists.';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isDuplicateKeyError(value: unknown): boolean {
  return isRecord(value) && value['code'] === DUPLICATE_KEY_ERROR_CODE;
}

function codeExists(): AppException {
  return new AppException(ErrorCode.COMPANY_CODE_EXISTS, CODE_EXISTS_MESSAGE, HttpStatus.CONFLICT);
}

@Injectable()
export class CompaniesService {
  constructor(
    @InjectModel(Company.name)
    private readonly companyModel: Model<CompanyDocument>,
    @InjectModel(CompanyMembership.name)
    private readonly membershipModel: Model<CompanyMembershipDocument>,
    private readonly companyUsers: CompanyUsersService,
    private readonly audit: AuditService,
  ) {}

  /**
   * Creates a company and its first administrator (`admin01`), as one operation.
   *
   * The two halves are inseparable on purpose. A company with no ADMIN cannot be
   * administered, and the only role that could appoint one is the role that is
   * missing — so creating the company alone would produce something stuck.
   *
   * NOT transactional; compensated instead. If the administrator cannot be
   * created (an email already in use, say), the company written a moment
   * earlier is deleted again, so a failed request leaves nothing behind.
   */
  /**
   * `actor` is `null` only for the development seed script, which has no
   * authenticated caller; the creation is then attributed to the new admin.
   */
  async create(actor: AuthUser | null, dto: CreateCompanyDto): Promise<CreatedCompanyView> {
    const code = normalizeCompanyCode(dto.code);

    if ((await this.companyModel.exists({ code }).exec()) !== null) {
      throw codeExists();
    }

    let company: CompanyDocument;
    try {
      company = await this.companyModel.create({ name: dto.name, code, isActive: true });
    } catch (error: unknown) {
      // The unique index is the authority: two concurrent creations of the same
      // code both pass the check above, and exactly one lands here.
      if (isDuplicateKeyError(error)) throw codeExists();
      throw error;
    }

    let admin: CreatedCompanyUser;
    try {
      admin = await this.companyUsers.create(company._id, {
        name: dto.admin.name,
        password: dto.admin.password,
        email: dto.admin.email,
        role: CompanyRole.ADMIN,
      });
    } catch (error: unknown) {
      await this.companyModel.deleteOne({ _id: company._id }).exec();
      throw error;
    }

    /*
     * ============ THE ONE PLACE THE CONTEXT IS CONSTRUCTED ============
     * Everywhere else, the company context arrives from CompanyContextGuard
     * having verified the caller's membership. Here it cannot: the company came
     * into existence a moment ago and the SUPER_ADMIN creating it is not a
     * member of it. `actorRole` is omitted precisely because the actor held no
     * role here.
     * =================================================================
     */
    await this.audit.record(
      { id: company._id.toString(), code: company.code, name: company.name },
      actor ?? toAuthUser(admin.user),
      {
        action: AuditAction.COMPANY_CREATED,
        targetType: AuditTargetType.COMPANY,
        targetId: company._id,
        summary: `Created company ${auditText(company.name)} (${company.code})`,
        metadata: {
          code: company.code,
          initialAdminUserId: admin.user._id.toString(),
          initialAdminUsername: admin.membership.username,
        },
      },
    );

    return {
      company: toCompanyView(company),
      admin: toCompanyMemberView(admin.membership, {
        id: admin.user._id.toString(),
        name: admin.user.name,
        email: admin.user.email ?? null,
      }),
    };
  }

  /** Exact lookup by code, normalised the same way it was stored. */
  async findByCode(code: string): Promise<CompanyDocument | null> {
    const normalized = normalizeCompanyCode(code);
    if (normalized === '') return null;
    return this.companyModel.findOne({ code: normalized }).exec();
  }

  /** The membership a company login names, or `null`. Login only. */
  async findMembershipByUsername(
    companyId: Types.ObjectId,
    username: string,
  ): Promise<CompanyMembershipDocument | null> {
    const normalized = normalizeUsername(username);
    if (normalized === '') return null;
    return this.membershipModel.findOne({ company: companyId, username: normalized }).exec();
  }

  /**
   * Every company on the platform. Reachable only with `platform:company_list`,
   * so this is a SUPER_ADMIN view and is not tenant-scoped by design.
   */
  async listAll(): Promise<CompanyView[]> {
    const companies = await this.companyModel.find().sort({ name: 1 }).exec();
    return companies.map(toCompanyView);
  }

  /**
   * The companies a user may enter — active memberships in active companies.
   *
   * Drives the mobile company selector and `/auth/me`. An inactive membership or
   * a suspended company is omitted rather than shown as unavailable: the user
   * cannot act on either, and listing them invites a confusing dead end.
   */
  async listForUser(userId: string): Promise<CompanyMembershipView[]> {
    if (!Types.ObjectId.isValid(userId)) {
      return [];
    }

    const memberships = await this.membershipModel
      .find({ user: new Types.ObjectId(userId), isActive: true })
      .exec();

    if (memberships.length === 0) {
      return [];
    }

    // One query for the companies rather than `populate` per membership, and
    // the filter is applied here so a suspended company drops out.
    const companies = await this.companyModel
      .find({ _id: { $in: memberships.map((membership) => membership.company) }, isActive: true })
      .exec();

    const byId = new Map(companies.map((company) => [company._id.toString(), company]));

    return memberships
      .map((membership) => {
        const company = byId.get(membership.company.toString());
        return company === undefined ? null : toCompanyMembershipView(membership, company);
      })
      .filter((view): view is CompanyMembershipView => view !== null)
      .sort((left, right) => left.company.name.localeCompare(right.company.name));
  }

  /**
   * Loads a company the caller has ALREADY been authorised for.
   *
   * Callers reach this with an id from a verified CompanyContext, so a miss here
   * means the company was deleted between the guard and the handler rather than
   * an access attempt — hence a plain not-found rather than the guard's
   * deliberately vague access-denied.
   */
  async findByIdOrThrow(companyId: string): Promise<CompanyDocument> {
    const company = Types.ObjectId.isValid(companyId)
      ? await this.companyModel.findById(companyId).exec()
      : null;

    if (company === null) {
      throw new AppException(
        ErrorCode.COMPANY_NOT_FOUND,
        COMPANY_NOT_FOUND_MESSAGE,
        HttpStatus.NOT_FOUND,
      );
    }

    return company;
  }

  async update(
    context: CompanyContext,
    actor: AuthUser,
    dto: UpdateCompanyDto,
  ): Promise<CompanyView> {
    const company = await this.findByIdOrThrow(context.id);
    const previousName = company.name;

    if (dto.name !== undefined) {
      company.name = dto.name;
    }

    await company.save();

    /*
     * Only when something actually changed. A PATCH that resends the current
     * name is a request that did nothing, and section 68 is about keeping the
     * trail free of records that answer no question.
     *
     * The names themselves are recorded rather than just "name changed": a
     * company name is not a secret, and "renamed X to Y" is the whole content of
     * the event. Section 24's warning is about configuration VALUES that carry
     * secrets, and nothing of that kind is editable here.
     */
    if (dto.name !== undefined && dto.name !== previousName) {
      await this.audit.record(context, actor, {
        action: AuditAction.COMPANY_UPDATED,
        targetType: AuditTargetType.COMPANY,
        targetId: company._id,
        summary: `Renamed the company from ${auditText(previousName, 40)} to ${auditText(company.name, 40)}`,
        metadata: { changed: ['name'], previousName, newName: company.name },
      });
    }

    return toCompanyView(company);
  }
}
