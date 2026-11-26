import { HttpStatus, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, type Types } from 'mongoose';

import { AppException, ErrorCode } from '@/common';
import { PasswordService } from '@/modules/auth/password.service';
import { SequenceService } from '@/modules/sequences/sequence.service';
import { DEFAULT_GLOBAL_ROLE } from '@/modules/users/enums/global-role.enum';
import type { UserDocument } from '@/modules/users/schemas/user.schema';
import { UsersService } from '@/modules/users/users.service';

import type { CompanyRole } from './enums/company-role.enum';
import {
  CompanyMembership,
  type CompanyMembershipDocument,
} from './schemas/company-membership.schema';

const DUPLICATE_KEY_ERROR_CODE = 11000;

/**
 * Attempts at a free username before giving up.
 *
 * The counter normally hands out a free number first time. A retry happens
 * only when the counter is behind the data — a username written by a
 * migration or by hand — and each retry moves the counter on by one, so this
 * bound is about a pathological state, not ordinary contention.
 */
const MAX_USERNAME_ATTEMPTS = 25;

const EMAIL_EXISTS_MESSAGE = 'An account with this email already exists.';

/**
 * Usernames never expire, so their counter is not per year. The shared
 * sequence store keys counters by year; 0 means "forever".
 */
export const USERNAME_SEQUENCE_YEAR = 0;

/** Counter purpose for one role's usernames, e.g. `username-staff`. */
export function usernameSequencePurpose(role: CompanyRole): string {
  return `username-${role.toLowerCase()}`;
}

/** `admin01`, `staff12`, `manager100` — at least two digits. */
export function formatUsername(role: CompanyRole, n: number): string {
  return `${role.toLowerCase()}${String(n).padStart(2, '0')}`;
}

/** Parses the number back out of a generated username, or `null`. */
export function parseUsernameNumber(role: CompanyRole, username: string): number | null {
  const prefix = role.toLowerCase();
  if (!username.startsWith(prefix)) return null;
  const digits = username.slice(prefix.length);
  return /^\d+$/.test(digits) ? Number(digits) : null;
}

export interface NewCompanyUserInput {
  name: string;
  password: string;
  email?: string | undefined;
  role: CompanyRole;
}

export interface CreatedCompanyUser {
  user: UserDocument;
  membership: CompanyMembershipDocument;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isDuplicateKeyError(value: unknown): value is Record<string, unknown> {
  return isRecord(value) && value['code'] === DUPLICATE_KEY_ERROR_CODE;
}

/** True when a duplicate-key error came from the `{ company, username }` index. */
function isUsernameCollision(error: Record<string, unknown>): boolean {
  const keyPattern = error['keyPattern'];
  return isRecord(keyPattern) && 'username' in keyPattern;
}

/**
 * Creates company users: an account plus its membership, with a generated
 * username.
 *
 * WHY THE NUMBER COMES FROM A COUNTER. "Count the admins and add one" hands the
 * same number to two administrators pressing Create together. The shared
 * `SequenceService` increments atomically, so concurrent callers get distinct
 * numbers, and the unique `{ company, username }` index is the backstop if the
 * counter ever falls behind the data.
 *
 * Numbers are not reused. Users are deactivated rather than deleted, so a
 * retired `staff02` still owns its history — handing the name to a new person
 * would make the audit trail ambiguous.
 *
 * NOT TRANSACTIONAL, for the same reason company creation is not: the pair is
 * small and the failure is compensated — if the membership cannot be written,
 * the account created for it is deleted again.
 */
@Injectable()
export class CompanyUsersService {
  constructor(
    @InjectModel(CompanyMembership.name)
    private readonly membershipModel: Model<CompanyMembershipDocument>,
    private readonly usersService: UsersService,
    private readonly passwordService: PasswordService,
    private readonly sequences: SequenceService,
  ) {}

  async create(companyId: Types.ObjectId, input: NewCompanyUserInput): Promise<CreatedCompanyUser> {
    // Cheap pre-check so the common duplicate does not pay for a hash. The
    // partial unique index on email is the real guarantee.
    if (input.email !== undefined && (await this.usersService.existsByEmail(input.email))) {
      throw emailExists();
    }

    const passwordHash = await this.passwordService.hash(input.password);

    let user: UserDocument;
    try {
      user = await this.usersService.create({
        name: input.name,
        email: input.email,
        passwordHash,
        // Company users are never platform operators.
        globalRole: DEFAULT_GLOBAL_ROLE,
      });
    } catch (error: unknown) {
      if (isDuplicateKeyError(error)) throw emailExists();
      throw error;
    }

    try {
      const membership = await this.createMembership(companyId, user._id, input.role);
      return { user, membership };
    } catch (error: unknown) {
      await this.usersService.deleteById(user._id);
      throw error;
    }
  }

  /** Creates the membership under the next free `<role><NN>` username. */
  private async createMembership(
    companyId: Types.ObjectId,
    userId: Types.ObjectId,
    role: CompanyRole,
  ): Promise<CompanyMembershipDocument> {
    const purpose = usernameSequencePurpose(role);

    for (let attempt = 1; attempt <= MAX_USERNAME_ATTEMPTS; attempt += 1) {
      const n = await this.sequences.next(companyId.toString(), purpose, USERNAME_SEQUENCE_YEAR);
      try {
        return await this.membershipModel.create({
          user: userId,
          company: companyId,
          role,
          username: formatUsername(role, n),
          isActive: true,
        });
      } catch (error: unknown) {
        if (isDuplicateKeyError(error) && isUsernameCollision(error)) {
          continue;
        }
        throw error;
      }
    }

    throw new Error(`Could not allocate a free ${role.toLowerCase()} username.`);
  }
}

function emailExists(): AppException {
  return new AppException(ErrorCode.AUTH_EMAIL_EXISTS, EMAIL_EXISTS_MESSAGE, HttpStatus.CONFLICT);
}
