import { HttpStatus, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import { AppException, ErrorCode } from '@/common';
import { AuditService, auditText } from '@/modules/audit/audit.service';
import { AuditAction } from '@/modules/audit/enums/audit-action.enum';
import { AuditTargetType } from '@/modules/audit/enums/audit-target.enum';
import type { CompanyContext } from '@/modules/authz/authz.types';
import { PasswordService } from '@/modules/auth/password.service';
import { RefreshToken, type RefreshTokenDocument } from '@/modules/auth/schemas/refresh-token.schema';
import type { AuthUser } from '@/modules/users/dto/auth-user.dto';
import { GlobalRole } from '@/modules/users/enums/global-role.enum';
import { UsersService } from '@/modules/users/users.service';

import { CompanyUsersService } from './company-users.service';

import {
  type CompanyMemberView,
  toCompanyMemberView,
} from './dto/company-response.dto';
import type {
  CreateMemberDto,
  ResetMemberPasswordDto,
  UpdateMemberDto,
} from './dto/company-request.dto';
import { canGrantRole, CompanyRole } from './enums/company-role.enum';
import {
  CompanyMembership,
  type CompanyMembershipDocument,
} from './schemas/company-membership.schema';
import { Company, type CompanyDocument } from './schemas/company.schema';


const MEMBER_NOT_FOUND_MESSAGE = 'Member not found in this company.';
const SHARED_ACCOUNT_MESSAGE =
  "This person's account is also used in another company, so only a platform administrator can reset its password.";
const PLATFORM_ACCOUNT_MESSAGE = 'A platform administrator account cannot be reset from here.';
const CANNOT_GRANT_ROLE_MESSAGE = 'You cannot grant a role higher than your own.';
const SELF_MANAGEMENT_MESSAGE =
  'You cannot change your own membership. Ask another administrator.';
const LAST_ADMIN_MESSAGE =
  'This is the last active administrator. Appoint another one first.';
const NO_CHANGES_MESSAGE = 'Provide a role or an active state to change.';

function memberNotFound(): AppException {
  return new AppException(
    ErrorCode.MEMBERSHIP_NOT_FOUND,
    MEMBER_NOT_FOUND_MESSAGE,
    HttpStatus.NOT_FOUND,
  );
}

function forbidden(code: ErrorCode, message: string): AppException {
  return new AppException(code, message, HttpStatus.FORBIDDEN);
}

/**
 * Company membership administration.
 *
 * EVERY method here is tenant-scoped by construction: each one takes a verified
 * {@link CompanyContext} and filters on `context.id`. There is no method that
 * accepts a bare company id, so a caller cannot reach another tenant's
 * memberships even by mistake — the only way to obtain a context is to pass
 * CompanyContextGuard.
 *
 * Reaching these methods already requires `company:manage_users` (enforced
 * declaratively on the controller). What lives here is the set of rules
 * permissions cannot express, because they compare the actor to the target:
 *
 *   - you may not grant a role above your own
 *   - you may not edit your own membership
 *   - the last active ADMIN may not be demoted, deactivated or removed
 */
@Injectable()
export class MembershipsService {
  constructor(
    @InjectModel(CompanyMembership.name)
    private readonly membershipModel: Model<CompanyMembershipDocument>,
    @InjectModel(RefreshToken.name)
    private readonly refreshTokenModel: Model<RefreshTokenDocument>,
    @InjectModel(Company.name)
    private readonly companyModel: Model<CompanyDocument>,
    private readonly usersService: UsersService,
    private readonly companyUsers: CompanyUsersService,
    private readonly passwordService: PasswordService,
    private readonly audit: AuditService,
  ) {}

  /** Every member of the company in context, active or not. */
  async list(context: CompanyContext): Promise<CompanyMemberView[]> {
    const memberships = await this.membershipModel
      .find({ company: new Types.ObjectId(context.id) })
      .sort({ createdAt: 1 })
      .exec();

    if (memberships.length === 0) {
      return [];
    }

    const users = await this.usersService.findManyByIds(
      memberships.map((membership) => membership.user.toString()),
    );
    const byId = new Map(users.map((user) => [user._id.toString(), user]));

    return memberships
      .map((membership) => {
        const user = byId.get(membership.user.toString());
        // A membership whose user was deleted is inconsistent data, not
        // something to render as a row with blank fields.
        return user === undefined
          ? null
          : toCompanyMemberView(membership, {
              id: user._id.toString(),
              name: user.name,
              email: user.email ?? null,
            });
      })
      .filter((view): view is CompanyMemberView => view !== null);
  }

  /**
   * Creates a user directly inside the company in context.
   *
   * The username is generated from the role (`staff03`) and returned, so the
   * administrator can hand it over together with the company code and the
   * password they chose.
   */
  async create(
    context: CompanyContext,
    actor: AuthUser,
    dto: CreateMemberDto,
  ): Promise<CompanyMemberView> {
    this.assertCanGrant(context, dto.role);

    const { user, membership } = await this.companyUsers.create(new Types.ObjectId(context.id), {
      name: dto.name,
      password: dto.password,
      email: dto.email,
      role: dto.role,
    });

    // The email is deliberately absent from both the summary and the
    // metadata — the username and the name identify the person.
    await this.audit.record(context, actor, {
      action: AuditAction.MEMBER_ADDED,
      targetType: AuditTargetType.MEMBERSHIP,
      targetId: membership._id,
      summary: `Created ${auditText(user.name)} (${membership.username}) as ${dto.role}`,
      metadata: { role: dto.role, userId: user._id.toString(), username: membership.username },
    });

    return toCompanyMemberView(membership, {
      id: user._id.toString(),
      name: user.name,
      email: user.email ?? null,
    });
  }

  /**
   * Sets a new password for a member and signs them out everywhere.
   *
   * The password belongs to the ACCOUNT, not the membership, so resetting it
   * here would also change how that person signs into any other company. An
   * administrator of one tenant must not hold that power over another, so a
   * company administrator is refused for an account with memberships
   * elsewhere. The PLATFORM is not — a SUPER_ADMIN acting with no membership
   * in this company: its authority already covers the whole account, and
   * without it a shared account (or a company whose only ADMIN forgot their
   * password) would have no way back in. A SUPER_ADMIN who IS a member here
   * acts as that member, under the company's rules. A platform account is
   * refused to everyone. Same actor-versus-target rules as a role change: not
   * yourself, and not anyone above your own role.
   *
   * A platform reset is marked as the platform's in the audit record, and for
   * a shared account it is recorded in every company the account belongs to —
   * see the notes above those calls.
   */
  async resetPassword(
    context: CompanyContext,
    actor: AuthUser,
    membershipId: string,
    dto: ResetMemberPasswordDto,
  ): Promise<void> {
    const membership = await this.findMemberOrThrow(context, membershipId);
    this.assertNotSelf(context, membership);
    this.assertCanGrant(context, membership.role);

    const user = await this.usersService.findById(membership.user.toString());
    if (user === null) {
      throw memberNotFound();
    }
    if (user.globalRole === GlobalRole.SUPER_ADMIN) {
      throw forbidden(ErrorCode.PERMISSION_DENIED, PLATFORM_ACCOUNT_MESSAGE);
    }

    /*
     * ONE condition for both platform rules below — the shared-account bypass
     * and the audit marker — so they cannot disagree: the platform is a
     * SUPER_ADMIN acting here with no membership. (The guard only ever leaves
     * the membership out for a SUPER_ADMIN; both halves are stated anyway.)
     */
    const actingAsPlatform =
      actor.globalRole === GlobalRole.SUPER_ADMIN && context.membership === undefined;

    /*
     * The account's memberships in OTHER companies, read before anything is
     * written. They decide the company-administrator refusal below, and for a
     * platform reset they are where the extra audit records go. Reading them
     * after the password changed would let a failed read turn a completed
     * reset into an error — with those records missing.
     */
    const elsewhere = await this.membershipModel
      .find({ user: user._id, company: { $ne: new Types.ObjectId(context.id) } })
      .exec();

    // Company administrators only: a tenant's authority stops at its own
    // boundary, while the platform's already spans the account's other
    // companies — and is the only authority that can reset a shared account.
    if (!actingAsPlatform && elsewhere.length > 0) {
      throw forbidden(ErrorCode.PERMISSION_DENIED, SHARED_ACCOUNT_MESSAGE);
    }

    const otherCompanies =
      actingAsPlatform && elsewhere.length > 0
        ? await this.companyModel
            .find({ _id: { $in: elsewhere.map((other) => other.company) } })
            .exec()
        : [];

    const passwordHash = await this.passwordService.hash(dto.password);
    await this.usersService.setPasswordHash(user._id.toString(), passwordHash);

    // Every refresh token goes: a reset usually means the old password (or a
    // device holding a session) is no longer trusted. Same effect as
    // TokenService.revokeAllForUser, which this module cannot import without
    // a cycle (AuthModule imports CompaniesModule).
    await this.refreshTokenModel
      .updateMany({ user: user._id, revokedAt: null }, { $set: { revokedAt: new Date() } })
      .exec();

    /*
     * A SUPER_ADMIN with no membership here appears in no member list, so the
     * company's administrators must be able to tell from the record alone that
     * the platform reset this login, not one of them. `byPlatform` is absent
     * rather than false on an ordinary reset, as `actorRole` is absent the
     * other way round.
     */
    const target = `${auditText(user.name)} (${membership.username})`;

    await this.audit.record(context, actor, {
      action: AuditAction.MEMBER_PASSWORD_RESET,
      targetType: AuditTargetType.MEMBERSHIP,
      targetId: membership._id,
      summary: actingAsPlatform
        ? `Platform administrator reset the password of ${target}`
        : `Reset the password of ${target}`,
      metadata: {
        userId: user._id.toString(),
        username: membership.username,
        ...(actingAsPlatform ? { byPlatform: true } : {}),
      },
    });

    if (actingAsPlatform) {
      await this.recordPlatformResetElsewhere(actor, user._id, user.name, elsewhere, otherCompanies);
    }
  }

  /**
   * A platform reset of a SHARED account changes its login, and ends its
   * sessions, in every company it belongs to, not only the one the reset went
   * through. Each of those companies' administrators would otherwise see a
   * member's password stop working with nothing in their own trail — and the
   * operator, by choosing the company to go through, would be choosing which
   * tenant gets the record.
   *
   * So each other company gets the same record in its OWN terms: its
   * membership as the target, its username, the platform marker. It never
   * names the company the reset was done through, so one tenant does not learn
   * where else the person works.
   *
   * Takes what `resetPassword` read BEFORE the password changed, so nothing
   * here can fail after the fact: it only calls `AuditService.record`, which
   * does not throw.
   */
  private async recordPlatformResetElsewhere(
    actor: AuthUser,
    userId: Types.ObjectId,
    userName: string,
    elsewhere: readonly CompanyMembershipDocument[],
    companies: readonly CompanyDocument[],
  ): Promise<void> {
    const byId = new Map(companies.map((company) => [company._id.toString(), company]));

    for (const other of elsewhere) {
      const company = byId.get(other.company.toString());
      if (company === undefined) continue;

      // No membership: the platform acted, so the record has no actor role.
      await this.audit.record(
        { id: company._id.toString(), code: company.code, name: company.name },
        actor,
        {
          action: AuditAction.MEMBER_PASSWORD_RESET,
          targetType: AuditTargetType.MEMBERSHIP,
          targetId: other._id,
          summary: `Platform administrator reset the password of ${auditText(userName)} (${other.username})`,
          metadata: { userId: userId.toString(), username: other.username, byPlatform: true },
        },
      );
    }
  }

  /**
   * Changes a member's role, their access, or both.
   *
   * Reactivating a deactivated member is this same call with
   * `isActive: true`.
   */
  async update(
    context: CompanyContext,
    actor: AuthUser,
    membershipId: string,
    dto: UpdateMemberDto,
  ): Promise<CompanyMemberView> {
    if (dto.role === undefined && dto.isActive === undefined) {
      throw new AppException(ErrorCode.BAD_REQUEST, NO_CHANGES_MESSAGE, HttpStatus.BAD_REQUEST);
    }

    const membership = await this.findMemberOrThrow(context, membershipId);
    this.assertNotSelf(context, membership);

    /*
     * The PREVIOUS role, read from the stored membership before anything is
     * changed. Section 22 is explicit that a client may not supply it, and the
     * reason is not hypothetical: a caller who could name the old role could
     * write "STAFF -> MANAGER" over what was really "ADMIN -> MANAGER" and make
     * a demotion of themselves look like a promotion of someone else.
     */
    const previousRole = membership.role;
    const previousActive = membership.isActive;

    if (dto.role !== undefined) {
      this.assertCanGrant(context, dto.role);
    }

    // Losing ADMIN happens either by demotion or by deactivation, so both are
    // checked against the same rule.
    const losesAdmin =
      membership.role === CompanyRole.ADMIN &&
      ((dto.role !== undefined && dto.role !== CompanyRole.ADMIN) || dto.isActive === false);

    if (losesAdmin) {
      await this.assertNotLastActiveAdmin(context, membership);
    }

    if (dto.role !== undefined) {
      membership.role = dto.role;
    }
    if (dto.isActive !== undefined) {
      membership.isActive = dto.isActive;
    }

    await membership.save();

    const user = await this.usersService.findById(membership.user.toString());
    if (user === null) {
      throw memberNotFound();
    }

    /*
     * ============ WHY THIS CAN RECORD TWO EVENTS ============
     * One request, but potentially two distinct things happened: a role change
     * and a deactivation are separate facts with separate consequences, and
     * folding them into one record would mean an investigator filtering for
     * MEMBER_DEACTIVATED misses the ones that also carried a demotion.
     *
     * Section 53 asks for one event per business event — not one per request.
     * Where the request changed one thing, exactly one record is written; the
     * `!==` guards below are what make that true, since a PATCH that resends
     * the current value changed nothing and must record nothing.
     * ========================================================
     */
    const name = auditText(user.name);

    if (dto.role !== undefined && dto.role !== previousRole) {
      await this.audit.record(context, actor, {
        action: AuditAction.MEMBER_ROLE_CHANGED,
        targetType: AuditTargetType.MEMBERSHIP,
        targetId: membership._id,
        summary: `Changed ${name}'s role from ${previousRole} to ${dto.role}`,
        metadata: {
          previousRole,
          newRole: dto.role,
          membershipId: membership._id.toString(),
          userId: user._id.toString(),
        },
      });
    }

    if (dto.isActive !== undefined && dto.isActive !== previousActive) {
      await this.audit.record(context, actor, {
        action: dto.isActive
          ? AuditAction.MEMBER_REACTIVATED
          : AuditAction.MEMBER_DEACTIVATED,
        targetType: AuditTargetType.MEMBERSHIP,
        targetId: membership._id,
        summary: `${dto.isActive ? 'Reactivated' : 'Deactivated'} ${name}`,
        metadata: { userId: user._id.toString() },
      });
    }

    return toCompanyMemberView(membership, {
      id: user._id.toString(),
      name: user.name,
      email: user.email ?? null,
    });
  }

  /**
   * Removes a member outright.
   *
   * Deletes the row rather than deactivating it, because that is what "remove"
   * means and it frees the unique { user, company } pair so the person can be
   * added again later. Deactivation remains available through `update` for
   * anyone whose history should keep resolving.
   */
  async remove(context: CompanyContext, actor: AuthUser, membershipId: string): Promise<void> {
    const membership = await this.findMemberOrThrow(context, membershipId);
    this.assertNotSelf(context, membership);

    if (membership.role === CompanyRole.ADMIN) {
      await this.assertNotLastActiveAdmin(context, membership);
    }

    // Read BEFORE the delete: afterwards there is nothing left to describe, and
    // "a membership was removed" with no idea whose is not an audit record.
    const removedRole = membership.role;
    const removedUser = membership.user.toString();
    const user = await this.usersService.findById(removedUser);

    await this.membershipModel.deleteOne({ _id: membership._id }).exec();

    /*
     * This is the one audited action whose target no longer exists by the time
     * the record is written, and it is why `targetId` is a soft reference that
     * nothing populates. The summary carries the identity instead — see
     * `AuditLog.targetId`.
     */
    await this.audit.record(context, actor, {
      action: AuditAction.MEMBER_REMOVED,
      targetType: AuditTargetType.MEMBERSHIP,
      targetId: membership._id,
      summary: `Removed ${auditText(user?.name ?? 'a member')} from the company`,
      metadata: { previousRole: removedRole, userId: removedUser },
    });
  }

  /**
   * Loads one membership, SCOPED TO THE COMPANY IN CONTEXT.
   *
   * The company filter is the point: a membership id from another tenant simply
   * does not match, so it reads as "no such member here" rather than reaching
   * across the boundary. This is the pattern every future company-owned
   * resource follows — see `docs/tenancy.md`.
   */
  private async findMemberOrThrow(
    context: CompanyContext,
    membershipId: string,
  ): Promise<CompanyMembershipDocument> {
    if (!Types.ObjectId.isValid(membershipId)) {
      throw memberNotFound();
    }

    const membership = await this.membershipModel
      .findOne({ _id: membershipId, company: new Types.ObjectId(context.id) })
      .exec();

    if (membership === null) {
      throw memberNotFound();
    }

    return membership;
  }

  /**
   * A SUPER_ADMIN acting without a membership has no company role, so there is
   * no role to compare against and the platform grant governs instead.
   */
  private assertCanGrant(context: CompanyContext, role: CompanyRole): void {
    const actorRole = context.membership?.role;
    if (actorRole === undefined) {
      return;
    }
    if (!canGrantRole(actorRole, role)) {
      throw forbidden(ErrorCode.PERMISSION_DENIED, CANNOT_GRANT_ROLE_MESSAGE);
    }
  }

  /**
   * Blocks editing your own membership.
   *
   * The failure this prevents is mundane and unrecoverable: the only ADMIN
   * demotes or deactivates themselves and the company is left with nobody who
   * can undo it. Requiring a second person keeps the action reversible.
   */
  private assertNotSelf(context: CompanyContext, membership: CompanyMembershipDocument): void {
    if (context.membership?.id === membership._id.toString()) {
      throw forbidden(ErrorCode.PERMISSION_DENIED, SELF_MANAGEMENT_MESSAGE);
    }
  }

  /**
   * Refuses to strip ADMIN from the company's last active one.
   *
   * Belt and braces alongside `assertNotSelf`: that rule stops you locking
   * yourself out, this one stops two administrators locking each other out, and
   * it is the check that keeps a company administrable at all.
   */
  private async assertNotLastActiveAdmin(
    context: CompanyContext,
    membership: CompanyMembershipDocument,
  ): Promise<void> {
    const otherActiveAdmins = await this.membershipModel
      .countDocuments({
        company: new Types.ObjectId(context.id),
        role: CompanyRole.ADMIN,
        isActive: true,
        _id: { $ne: membership._id },
      })
      .exec();

    if (otherActiveAdmins === 0) {
      throw forbidden(ErrorCode.PERMISSION_DENIED, LAST_ADMIN_MESSAGE);
    }
  }
}
