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
  email: string;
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
   * The ONLY read that opts into `passwordHash` (it is `select: false` in the
   * schema). Use it for credential verification and nothing else — the returned
   * document must never be handed to a serialiser.
   */
  async findByEmailWithPassword(email: string): Promise<UserDocument | null> {
    return this.userModel
      .findOne({ email: normalizeEmail(email) })
      .select('+passwordHash')
      .exec();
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
    return this.userModel.create({ ...input, email: normalizeEmail(input.email) });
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
