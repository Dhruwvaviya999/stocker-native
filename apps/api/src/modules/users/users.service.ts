import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import type { GlobalRole } from './enums/global-role.enum';
import { User, type UserDocument } from './schemas/user.schema';

/**
 * Fields a caller must supply to create a user. The global role is decided by
 * the caller's policy, never by request input — and note there is no company
 * role here at all: company authority is granted by creating a membership, not
 * by creating a user.
 */
export interface CreateUserInput {
  name: string;
  /** Optional: company users created by an administrator need not have one. */
  email?: string | undefined;
  /** Platform-login name; SUPER_ADMIN accounts only. */
  platformUsername?: string | undefined;
  passwordHash: string;
  globalRole: GlobalRole;
}

/**
 * The single definition of "the same email address".
 *
 * The schema applies `lowercase: true` on write, so every stored email is
 * already normalised; reads must apply the identical rule or a lookup for
 * `Ada@Example.com ` would miss the row stored as `ada@example.com`. Exported so
 * the auth layer normalises consistently instead of re-deriving the rule.
 */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

@Injectable()
export class UsersService {
  constructor(@InjectModel(User.name) private readonly userModel: Model<UserDocument>) {}

  /**
   * Returns `null` for an id that is not a valid ObjectId rather than letting
   * Mongoose throw a CastError. The id can come straight from a token subject or
   * a URL, so an attacker-supplied value must produce a clean miss, not a 500.
   */
  async findById(id: string): Promise<UserDocument | null> {
    if (!Types.ObjectId.isValid(id)) {
      return null;
    }
    return this.userModel.findById(id).exec();
  }

  /**
   * The reads that opt into `passwordHash` (it is `select: false` in the
   * schema). Use them for credential verification and nothing else — the
   * returned document must never be handed to a serialiser.
   */
  async findByIdWithPassword(id: string): Promise<UserDocument | null> {
    if (!Types.ObjectId.isValid(id)) {
      return null;
    }
    return this.userModel.findById(id).select('+passwordHash').exec();
  }

  /**
   * Platform login: the identifier is an email when it contains `@`, otherwise
   * a platform username. Both are stored lowercased.
   */
  async findByPlatformIdentifierWithPassword(identifier: string): Promise<UserDocument | null> {
    const normalized = identifier.trim().toLowerCase();
    if (normalized === '') {
      return null;
    }
    const filter = normalized.includes('@')
      ? { email: normalized }
      : { platformUsername: normalized };
    return this.userModel.findOne(filter).select('+passwordHash').exec();
  }

  async existsByEmail(email: string): Promise<boolean> {
    const match = await this.userModel.exists({ email: normalizeEmail(email) }).exec();
    return match !== null;
  }

  /**
   * Looks a user up by email WITHOUT the password hash.
   *
   * The counterpart to `findByEmailWithPassword`, for the callers that need to
   * identify a person rather than verify them — adding a member to a company,
   * seeding a company's first administrator. Because it does not opt into
   * `select: '+passwordHash'`, the returned document is safe to project.
   */
  async findByEmail(email: string): Promise<UserDocument | null> {
    return this.userModel.findOne({ email: normalizeEmail(email) }).exec();
  }

  /**
   * Loads several users at once, for rendering a list that references them.
   *
   * One query rather than a `populate` per row: a company member list is a
   * handful of memberships, and resolving their users individually would be a
   * query per member for no benefit. Invalid ids are dropped rather than
   * throwing — they can only come from data that is already inconsistent.
   */
  async findManyByIds(ids: readonly string[]): Promise<UserDocument[]> {
    const valid = ids.filter((id) => Types.ObjectId.isValid(id));
    if (valid.length === 0) {
      return [];
    }
    return this.userModel.find({ _id: { $in: valid.map((id) => new Types.ObjectId(id)) } }).exec();
  }

  /**
   * Inserts without a preceding existence check: "check then insert" is a race
   * two concurrent registrations can both win. The unique index on `email` is
   * the actual guarantee, so a duplicate surfaces as an E11000 error which is
   * deliberately allowed to propagate — the auth service translates it into
   * AUTH_EMAIL_EXISTS.
   */
  async create(input: CreateUserInput): Promise<UserDocument> {
    const email = input.email === undefined ? undefined : normalizeEmail(input.email);
    const platformUsername = input.platformUsername?.trim().toLowerCase();
    return this.userModel.create({
      name: input.name,
      passwordHash: input.passwordHash,
      globalRole: input.globalRole,
      // Omitted rather than stored as null/empty, so the partial unique
      // indexes ignore users without one.
      ...(email === undefined || email === '' ? {} : { email }),
      ...(platformUsername === undefined || platformUsername === ''
        ? {}
        : { platformUsername }),
    });
  }

  /** Replaces the stored hash. The caller hashes; this never sees a password. */
  async setPasswordHash(id: string, passwordHash: string): Promise<void> {
    await this.userModel.updateOne({ _id: id }, { $set: { passwordHash } }).exec();
  }

  /**
   * Compensation only: undoes a user created moments ago when the write that
   * was meant to accompany it (its membership) failed.
   */
  async deleteById(id: Types.ObjectId): Promise<void> {
    await this.userModel.deleteOne({ _id: id }).exec();
  }

  /**
   * Fire-and-forget bookkeeping: `updateOne` neither fetches nor returns the
   * document, so a successful login does not pay for a second round trip.
   * A malformed id is ignored rather than thrown — this runs after
   * authentication has already succeeded, and a CastError here would turn a
   * valid login into an error response.
   */
  async touchLastLogin(id: string): Promise<void> {
    if (!Types.ObjectId.isValid(id)) {
      return;
    }
    await this.userModel.updateOne({ _id: id }, { $set: { lastLoginAt: new Date() } }).exec();
  }
}
