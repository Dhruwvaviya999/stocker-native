import { IsBoolean, IsEnum, IsOptional, IsString, Matches, MaxLength } from 'class-validator';

import { BooleanQueryParam, PageQueryDto } from '@/common';

import { PushPlatform } from '../enums/push-platform.enum';
import { EXPO_PUSH_TOKEN_PATTERN, PUSH_TOKEN_MAX_LENGTH } from '../schemas/push-token.schema';

/**
 * The notification list.
 *
 * Extends `PageQueryDto`, so `limit` is capped at the application-wide maximum
 * by the validator rather than by this module remembering to. Section 25
 * forbids returning the full history and this is where that is enforced.
 */
export class NotificationListQueryDto extends PageQueryDto {
  /**
   * The only filter, and deliberately the only one.
   *
   * "All" and "Unread" is what a notification centre needs. Categories, type
   * filters and date ranges are what a notification centre acquires when nobody
   * asks whether anyone uses them — and with two notification types in
   * existence, a type filter would be a control with one useful setting.
   */
  @BooleanQueryParam()
  unreadOnly?: boolean;
}

/**
 * Registering a device.
 *
 * The user is NEVER in the body. It comes from the authenticated request, so
 * there is no field here for a caller to supply somebody else's id — which is
 * the structural version of the rule rather than a check that could be
 * forgotten.
 */
export class RegisterPushTokenDto {
  /**
   * Validated against Expo's own token shape.
   *
   * Not merely tidiness: the value is handed to a third-party endpoint, and a
   * pattern is what stops this collection becoming a place to store arbitrary
   * attacker-supplied strings that the API then transmits.
   */
  @IsString()
  @MaxLength(PUSH_TOKEN_MAX_LENGTH)
  @Matches(EXPO_PUSH_TOKEN_PATTERN, {
    message: 'token must be an Expo push token',
  })
  token: string;

  @IsEnum(PushPlatform)
  platform: PushPlatform;
}

/** Retiring a device — sign-out on that phone. */
export class DeactivatePushTokenDto {
  @IsString()
  @MaxLength(PUSH_TOKEN_MAX_LENGTH)
  token: string;
}

/**
 * Changing one's own push preferences.
 *
 * Every field optional so a screen can send only what changed. Unknown fields
 * are rejected by the global pipe's `forbidNonWhitelisted`, which is what
 * satisfies section 69 — an unrecognised preference is a 400, not a silently
 * ignored key.
 */
export class UpdateNotificationPreferencesDto {
  @IsOptional()
  @IsBoolean()
  pushEnabled?: boolean;

  @IsOptional()
  @IsBoolean()
  lowStockPushEnabled?: boolean;

  @IsOptional()
  @IsBoolean()
  outOfStockPushEnabled?: boolean;
}
