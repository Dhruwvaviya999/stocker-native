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
  type CompanyMemberView,
  toCompanyMemberView,
} from './dto/company-response.dto';
import type { AddMemberDto, UpdateMemberDto } from './dto/company-request.dto';
import { canGrantRole, CompanyRole } from './enums/company-role.enum';
import {
  CompanyMembership,
  type CompanyMembershipDocument,
} from './schemas/company-membership.schema';

const DUPLICATE_KEY_ERROR_CODE = 11000;

const MEMBER_NOT_FOUND_MESSAGE = 'Member not found in this company.';
const USER_NOT_FOUND_MESSAGE =
  'No account exists with that email. Ask them to register first, then add them.';
const ALREADY_MEMBER_MESSAGE = 'That person is already a member of this company.';
const CANNOT_GRANT_ROLE_MESSAGE = 'You cannot grant a role higher than your own.';
const SELF_MANAGEMENT_MESSAGE =
  'You cannot change your own membership. Ask another administrator.';
const LAST_ADMIN_MESSAGE =
  'This is the last active administrator. Appoint another one first.';
const NO_CHANGES_MESSAGE = 'Provide a role or an active state to change.';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isDuplicateKeyError(value: unknown): boolean {
  return isRecord(value) && value['code'] === DUPLICATE_KEY_ERROR_CODE;
}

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
    private readonly usersService: UsersService,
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
              email: user.email,
            });
      })
      .filter((view): view is CompanyMemberView => view !== null);
  }

  /** Adds an existing account to the company in context. */
  async add(
    context: CompanyContext,
    actor: AuthUser,
    dto: AddMemberDto,
  ): Promise<CompanyMemberView> {
    this.assertCanGrant(context, dto.role);

    const user = await this.usersService.findByEmail(dto.email);
    if (user === null) {
      // Distinguishable from "already a member" on purpose: an administrator
      // needs to know which of the two happened to act on it. Both require
      // `company:manage_users`, so this is not an open enumeration surface.
      throw new AppException(
        ErrorCode.MEMBERSHIP_NOT_FOUND,
        USER_NOT_FOUND_MESSAGE,
        HttpStatus.NOT_FOUND,
      );
    }

    try {
      const membership = await this.membershipModel.create({
        user: user._id,
        company: new Types.ObjectId(context.id),
        role: dto.role,
        isActive: true,
      });

      // AFTER the write, so a duplicate-key refusal below never records an
      // addition that did not happen. The email is deliberately absent from
      // both the summary and the metadata — the membership id and the name
      // identify the person, and section 60 keeps addresses out of here.
      await this.audit.record(context, actor, {
        action: AuditAction.MEMBER_ADDED,
        targetType: AuditTargetType.MEMBERSHIP,
        targetId: membership._id,
        summary: `Added ${auditText(user.name)} as ${dto.role}`,
        metadata: { role: dto.role, userId: user._id.toString() },
      });

      return toCompanyMemberView(membership, {
        id: user._id.toString(),
        name: user.name,
        email: user.email,
      });
    } catch (error: unknown) {
      // The unique { user, company } index is the authority, including for a
      // member who was previously deactivated — their row still exists.
      if (isDuplicateKeyError(error)) {
        throw new AppException(
          ErrorCode.MEMBERSHIP_ALREADY_EXISTS,
          ALREADY_MEMBER_MESSAGE,
          HttpStatus.CONFLICT,
        );
      }
      throw error;
    }
  }

  /**
   * Changes a member's role, their access, or both.
   *
   * Reactivating a previously removed member is this same call with
   * `isActive: true` — which is why `add` refusing a duplicate is not a dead
   * end.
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
      email: user.email,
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
