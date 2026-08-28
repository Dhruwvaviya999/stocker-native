import { HttpStatus, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import { AppException, ErrorCode } from '@/common';
import { AuditService, auditText } from '@/modules/audit/audit.service';
import { AuditAction } from '@/modules/audit/enums/audit-action.enum';
import { AuditTargetType } from '@/modules/audit/enums/audit-target.enum';
import type { CompanyContext } from '@/modules/authz/authz.types';
import type { AuthUser } from '@/modules/users/dto/auth-user.dto';
import { UsersService } from '@/modules/users/users.service';

import {
  type CompanyMembershipView,
  type CompanyView,
  toCompanyMembershipView,
  toCompanyView,
} from './dto/company-response.dto';
import type { CreateCompanyDto, UpdateCompanyDto } from './dto/company-request.dto';
import { CompanyRole } from './enums/company-role.enum';
import {
  CompanyMembership,
  type CompanyMembershipDocument,
} from './schemas/company-membership.schema';
import { Company, type CompanyDocument } from './schemas/company.schema';

const DUPLICATE_KEY_ERROR_CODE = 11000;

const COMPANY_NOT_FOUND_MESSAGE = 'Company not found.';
const SLUG_EXISTS_MESSAGE = 'A company with this identifier already exists.';
const ADMIN_NOT_FOUND_MESSAGE =
  'No account exists with that email. The initial administrator must register first.';

/** Longest generated slug before the uniqueness suffix is appended. */
const SLUG_BASE_MAX_LENGTH = 48;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isDuplicateKeyError(value: unknown): boolean {
  return isRecord(value) && value['code'] === DUPLICATE_KEY_ERROR_CODE;
}

/**
 * Derives a URL-safe slug from a company name.
 *
 * Latin letters and digits survive, everything else becomes a separator. A name
 * written in a non-Latin script therefore reduces to nothing, which is why the
 * caller falls back to a generated identifier rather than trusting this to
 * always produce something usable.
 */
export function slugify(name: string): string {
  return name
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, SLUG_BASE_MAX_LENGTH)
    .replace(/-+$/g, '');
}

@Injectable()
export class CompaniesService {
  constructor(
    @InjectModel(Company.name)
    private readonly companyModel: Model<CompanyDocument>,
    @InjectModel(CompanyMembership.name)
    private readonly membershipModel: Model<CompanyMembershipDocument>,
    private readonly usersService: UsersService,
    private readonly audit: AuditService,
  ) {}

  /**
   * Creates a company and installs its first administrator, as one operation.
   *
   * The two halves are inseparable on purpose. A company with no ADMIN cannot be
   * administered, and the only role that could appoint one is the role that is
   * missing — so creating the company alone would produce something permanently
   * stuck. Section 14's bootstrap path is exactly this.
   *
   * NOT transactional: a standalone mongod has no transactions, and requiring a
   * replica set to create a company would be a heavy dependency for one write
   * pair. The failure window is narrow and its outcome is a company with no
   * members, which a SUPER_ADMIN can still fix through the member endpoints
   * (that is precisely what SUPER_ADMIN_COMPANY_PERMISSIONS exists for).
   */
  async create(actor: AuthUser, dto: CreateCompanyDto): Promise<CompanyMembershipView> {
    // Resolved BEFORE the company is written: a typo in the admin's email should
    // fail cleanly, not leave an orphaned company behind.
    const admin = await this.usersService.findByEmail(dto.adminEmail);
    if (admin === null) {
      throw new AppException(
        ErrorCode.MEMBERSHIP_NOT_FOUND,
        ADMIN_NOT_FOUND_MESSAGE,
        HttpStatus.NOT_FOUND,
      );
    }

    const slug = await this.resolveSlug(dto.name, dto.slug);

    let company: CompanyDocument;
    try {
      company = await this.companyModel.create({ name: dto.name, slug, isActive: true });
    } catch (error: unknown) {
      // The unique index is the authority: two concurrent creations of the same
      // slug both pass the availability check, and exactly one lands here.
      if (isDuplicateKeyError(error)) {
        throw new AppException(
          ErrorCode.COMPANY_SLUG_EXISTS,
          SLUG_EXISTS_MESSAGE,
          HttpStatus.CONFLICT,
        );
      }
      throw error;
    }

    const membership = await this.membershipModel.create({
      user: admin._id,
      company: company._id,
      role: CompanyRole.ADMIN,
      isActive: true,
    });

    /*
     * ============ THE ONE PLACE THE CONTEXT IS CONSTRUCTED ============
     * Everywhere else, the company context arrives from CompanyContextGuard
     * having verified the caller's membership. Here it cannot: the company came
     * into existence three lines ago and the SUPER_ADMIN creating it is not a
     * member of it — the initial ADMIN membership above belongs to someone
     * else.
     *
     * So the context is built from the company that was just written, with no
     * membership. That absence is a fact rather than a gap: `actorRole` is
     * omitted precisely because the actor held no role here, which is exactly
     * what section 6 wants recorded — the actual actor, named, without the
     * SUPER_ADMIN status hiding or embellishing who they were.
     * =================================================================
     */
    await this.audit.record(
      { id: company._id.toString(), slug: company.slug, name: company.name },
      actor,
      {
        action: AuditAction.COMPANY_CREATED,
        targetType: AuditTargetType.COMPANY,
        targetId: company._id,
        summary: `Created company ${auditText(company.name)}`,
        metadata: { slug: company.slug, initialAdminUserId: admin._id.toString() },
      },
    );

    return toCompanyMembershipView(membership, company);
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

  /**
   * Picks a free slug: the requested one, or one derived from the name.
   *
   * An explicitly requested slug that is taken is an error the caller should
   * see. A DERIVED one is different — the caller never asked for that exact
   * string, so a numeric suffix is friendlier than refusing to create a company
   * because an unrelated tenant happens to share a name.
   */
  private async resolveSlug(name: string, requested: string | undefined): Promise<string> {
    if (requested !== undefined) {
      if (await this.slugExists(requested)) {
        throw new AppException(
          ErrorCode.COMPANY_SLUG_EXISTS,
          SLUG_EXISTS_MESSAGE,
          HttpStatus.CONFLICT,
        );
      }
      return requested;
    }

    const base = slugify(name);
    // A name with no Latin characters slugifies to nothing; fall back to
    // something valid rather than failing a legitimate company name.
    const seed = base.length > 0 ? base : 'company';

    if (!(await this.slugExists(seed))) {
      return seed;
    }

    // Bounded rather than unbounded: past a handful of collisions something is
    // wrong, and a suffix from the id keeps it unique without an endless scan.
    for (let suffix = 2; suffix <= 20; suffix += 1) {
      const candidate = `${seed}-${String(suffix)}`;
      if (!(await this.slugExists(candidate))) {
        return candidate;
      }
    }

    return `${seed}-${new Types.ObjectId().toString().slice(-6)}`;
  }

  private async slugExists(slug: string): Promise<boolean> {
    const match = await this.companyModel.exists({ slug: slug.trim().toLowerCase() }).exec();
    return match !== null;
  }
}
