import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import { CompanyRole } from '@/modules/companies/enums/company-role.enum';
import {
  CompanyMembership,
  type CompanyMembershipDocument,
} from '@/modules/companies/schemas/company-membership.schema';
import { User, type UserDocument } from '@/modules/users/schemas/user.schema';

/**
 * Who is told when stock needs attention.
 *
 * ===================== THE POLICY, AND WHY =====================
 * ADMIN and MANAGER. Not STAFF, and not globally.
 *
 * Reordering is a supervisory act in this application — MANAGER holds
 * `purchase:create` and `purchase:receive`, STAFF does not. Alerting somebody
 * about a condition they have no authority to resolve trains them to ignore
 * alerts, and the person who CAN act would be competing with them for
 * attention. So the alert goes to the people whose job it is.
 *
 * SUPER_ADMIN gets nothing by virtue of being SUPER_ADMIN. A platform operator
 * has no business in a tenant's operational chatter, and Phase 3 deliberately
 * declined to make SUPER_ADMIN a universal tenant bypass. If a platform
 * operator genuinely runs a company, they have a real membership in it, and
 * that membership is what this query finds — visible to that company's
 * administrators in the member list, like anybody else's.
 * ===============================================================
 */
const ALERT_ROLES: readonly CompanyRole[] = [CompanyRole.ADMIN, CompanyRole.MANAGER];

/**
 * Ceiling on recipients for one event.
 *
 * Section 79 forbids loading every eligible user without bounds. Fifty
 * administrators and managers in one company is already implausible; past that
 * the alert is broadcast rather than addressed, and writing hundreds of
 * documents per stock movement would make an ordinary sale expensive.
 *
 * Exceeding it is LOGGED rather than silently truncated — a company that hits
 * this has a policy problem worth knowing about.
 */
const MAX_RECIPIENTS = 50;

export interface AlertRecipient {
  readonly userId: Types.ObjectId;
}

@Injectable()
export class NotificationRecipientsService {
  private readonly logger = new Logger('NotificationRecipients');

  constructor(
    @InjectModel(CompanyMembership.name)
    private readonly membershipModel: Model<CompanyMembershipDocument>,
    @InjectModel(User.name)
    private readonly userModel: Model<UserDocument>,
  ) {}

  /**
   * Every user who should hear about an operational event in this company.
   *
   * TWO ACTIVE FLAGS, both checked, because they mean different things.
   * `membership.isActive` is "this person no longer works in this company";
   * `user.isActive` is "this account is disabled everywhere". Either one alone
   * would let a notification reach somebody who should not receive it, and the
   * brief calls out both cases.
   */
  async forCompany(companyId: string): Promise<AlertRecipient[]> {
    const company = new Types.ObjectId(companyId);

    const memberships = await this.membershipModel
      .find({ company, isActive: true, role: { $in: ALERT_ROLES } })
      .select('user')
      // One more than the cap, so exceeding it is detectable rather than
      // indistinguishable from landing exactly on it.
      .limit(MAX_RECIPIENTS + 1)
      .lean()
      .exec();

    if (memberships.length === 0) return [];

    if (memberships.length > MAX_RECIPIENTS) {
      this.logger.warn(
        `company has more than ${String(MAX_RECIPIENTS)} alert recipients; notifying the first ${String(MAX_RECIPIENTS)}`,
      );
    }

    const userIds = memberships.slice(0, MAX_RECIPIENTS).map((entry) => entry.user);

    // A second query rather than a `$lookup`: both sides are indexed, the sets
    // are tiny, and it keeps the disabled-account rule in one readable place.
    const users = await this.userModel
      .find({ _id: { $in: userIds }, isActive: true })
      .select('_id')
      .lean()
      .exec();

    return users.map((user) => ({ userId: user._id }));
  }
}

export { ALERT_ROLES, MAX_RECIPIENTS };
