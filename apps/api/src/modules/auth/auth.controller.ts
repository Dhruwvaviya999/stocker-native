import { Body, Controller, Get, HttpCode, HttpStatus, Post } from '@nestjs/common';

import { RateLimit } from '@/common';

import type { CompanyContext } from '@/modules/authz/authz.types';
import {
  CurrentCompanyOptional,
  CurrentPermissions,
} from '@/modules/authz/decorators/current-company.decorator';
import type { Permission } from '@/modules/authz/permissions';
import type { CurrentUserView } from '@/modules/companies/dto/company-response.dto';
import type { AuthUser } from '@/modules/users/dto/auth-user.dto';

import { AuthService } from './auth.service';
import { CurrentUser } from './decorators/current-user.decorator';
import { Public } from './decorators/public.decorator';
import type { AuthResponse, CompanyLoginResponse } from './dto/auth-response.dto';
import { LoginDto, PlatformLoginDto } from './dto/login.dto';
import { RefreshDto } from './dto/refresh.dto';

/**
 * Served under the `api/v1` global prefix, so these are `/api/v1/auth/*`.
 *
 * Handlers return the raw payload: the global ResponseInterceptor adds the
 * `{ success, data, timestamp, path }` envelope. Nothing here logs a request
 * body — every one of them carries a password or a token.
 */
@Controller('auth')
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  /*
   * There is NO registration endpoint. Company users are created by their
   * company's ADMIN, companies (with their first admin) by a SUPER_ADMIN, and
   * the first SUPER_ADMIN by the `grant:super-admin` script.
   *
   * Ten FAILURES per five minutes per address; successes are refunded. Keyed by
   * address rather than by username on purpose — a username-keyed limit would
   * let anybody lock any user out by guessing at their name.
   */
  @RateLimit('login')
  @Public()
  @Post('login')
  @HttpCode(HttpStatus.OK)
  login(@Body() dto: LoginDto): Promise<CompanyLoginResponse> {
    return this.authService.login(dto);
  }

  /** SUPER_ADMIN login. Shares the login rate-limit bucket with company login. */
  @RateLimit('login')
  @Public()
  @Post('platform/login')
  @HttpCode(HttpStatus.OK)
  platformLogin(@Body() dto: PlatformLoginDto): Promise<AuthResponse> {
    return this.authService.platformLogin(dto);
  }

  @RateLimit('refresh')
  @Public()
  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  refresh(@Body() dto: RefreshDto): Promise<AuthResponse> {
    return this.authService.refresh(dto.refreshToken);
  }

  /**
   * Public and body-driven on purpose: the access token has usually already
   * expired by the time a client signs out, and a logout that cannot run leaves
   * a live refresh token behind. Idempotent — an unknown token still answers OK.
   */
  @Public()
  @Post('logout')
  @HttpCode(HttpStatus.OK)
  logout(@Body() dto: RefreshDto): Promise<void> {
    return this.authService.logout(dto.refreshToken);
  }

  /**
   * The caller, the companies they may enter, and what they may do right now.
   *
   * The user itself costs no lookup — the guard already loaded and validated it
   * on this very request. The company list is one additional indexed query, and
   * this is the ONE place it happens: the mobile client calls `/auth/me` once at
   * launch and caches the result, rather than every screen asking who it is.
   *
   * `permissions` reflects this request's company context, so calling `/auth/me`
   * with an `X-Company-Id` header answers "what may I do in that company?".
   */
  @Get('me')
  me(
    @CurrentUser() user: AuthUser,
    @CurrentCompanyOptional() company: CompanyContext | undefined,
    @CurrentPermissions() permissions: ReadonlySet<Permission>,
  ): Promise<CurrentUserView> {
    return this.authService.getCurrentUserView(user, company, permissions);
  }
}
