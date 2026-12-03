import { Body, Controller, Get, HttpCode, HttpStatus, Param, Patch, Post, Query } from '@nestjs/common';

import { RateLimit, type PaginatedResult } from '@/common';
import type { CompanyContext } from '@/modules/authz/authz.types';
import { CurrentCompany } from '@/modules/authz/decorators/current-company.decorator';
import { CurrentUser } from '@/modules/auth/decorators/current-user.decorator';
import type { AuthUser } from '@/modules/users/dto/auth-user.dto';

import {
  DeactivatePushTokenDto,
  NotificationListQueryDto,
  RegisterPushTokenDto,
  UpdateNotificationPreferencesDto,
} from './dto/notification-request.dto';
import {
  toNotificationView,
  toPreferencesView,
  type NotificationPreferencesView,
  type NotificationView,
  type UnreadCountView,
} from './dto/notification-response.dto';
import { NotificationsService } from './notifications.service';

/**
 * The notification centre.
 *
 * ============ WHY THERE ARE NO `@RequirePermissions` HERE ============
 * Every route below acts on the CALLER'S OWN notifications, and every query in
 * the service carries `recipient: <authenticated user>` in its filter. That is
 * an ownership check, and it is strictly stronger than a permission for this
 * purpose: a permission says "people like you may do this", ownership says
 * "this is yours".
 *
 * Section 41 offers `notification:read` / `notification:update` /
 * `notification:preferences` and section 42 immediately points out that a user
 * must not need ADMIN authority to mark their own notification read. Adding
 * three permissions that every role would hold, guarding operations that are
 * already ownership-scoped, would be three more rows in the matrix and no more
 * security — and a permission that is never withheld teaches readers of the
 * matrix that permissions do not mean much.
 *
 * Authentication is still enforced: `JwtAuthGuard` runs globally, and the
 * company context comes from `CompanyContextGuard`, so these routes are
 * unreachable without a verified membership in the company being read.
 * =====================================================================
 */
@Controller('notifications')
export class NotificationsController {
  constructor(private readonly notifications: NotificationsService) {}

  /**
   * Declared BEFORE `:id`-shaped routes would be, so `unread-count` and
   * `preferences` are never parsed as an id. Nest matches in declaration order.
   */
  @Get('unread-count')
  unreadCount(
    @CurrentCompany() company: CompanyContext,
    @CurrentUser() user: AuthUser,
  ): Promise<UnreadCountView> {
    return this.notifications.unreadCount(company, user.id);
  }

  @Get('preferences')
  async preferences(@CurrentUser() user: AuthUser): Promise<NotificationPreferencesView> {
    return toPreferencesView(await this.notifications.preferences(user.id));
  }

  @Patch('preferences')
  async updatePreferences(
    @CurrentUser() user: AuthUser,
    @Body() dto: UpdateNotificationPreferencesDto,
  ): Promise<NotificationPreferencesView> {
    return toPreferencesView(await this.notifications.updatePreferences(user.id, dto));
  }

  /**
   * Registering a device.
   *
   * Rate limited despite being authenticated, which section 75 asks for. The
   * upsert already makes repeat registration idempotent, so the limit is not
   * about row count — it is about a client bug or a hostile caller turning app
   * launches into a write loop against a third-party-facing collection.
   */
  @RateLimit('pushToken')
  @Post('push-token')
  @HttpCode(HttpStatus.OK)
  registerPushToken(
    @CurrentUser() user: AuthUser,
    @Body() dto: RegisterPushTokenDto,
  ): Promise<{ registered: true }> {
    return this.notifications.registerPushToken(user.id, dto.token, dto.platform);
  }

  @RateLimit('pushToken')
  @Post('push-token/deactivate')
  @HttpCode(HttpStatus.OK)
  deactivatePushToken(
    @CurrentUser() user: AuthUser,
    @Body() dto: DeactivatePushTokenDto,
  ): Promise<{ deactivated: true }> {
    return this.notifications.deactivatePushToken(user.id, dto.token);
  }

  @Patch('read-all')
  @HttpCode(HttpStatus.OK)
  markAllRead(
    @CurrentCompany() company: CompanyContext,
    @CurrentUser() user: AuthUser,
  ): Promise<{ updated: number }> {
    return this.notifications.markAllRead(company, user.id);
  }

  @Get()
  async list(
    @CurrentCompany() company: CompanyContext,
    @CurrentUser() user: AuthUser,
    @Query() query: NotificationListQueryDto,
  ): Promise<PaginatedResult<NotificationView>> {
    const page = await this.notifications.list(company, user.id, query);
    return { items: page.items.map(toNotificationView), meta: page.meta };
  }

  /**
   * Marks one notification read.
   *
   * Declared LAST: `:id` would otherwise swallow `unread-count`, `preferences`
   * and `read-all`.
   */
  @Patch(':id/read')
  async markRead(
    @CurrentCompany() company: CompanyContext,
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
  ): Promise<NotificationView> {
    return toNotificationView(await this.notifications.markRead(company, user.id, id));
  }
}
