import { Body, Controller, Get, HttpCode, HttpStatus, Post } from '@nestjs/common';

import type { AuthUser } from '@/modules/users/dto/auth-user.dto';

import { AuthService } from './auth.service';
import { CurrentUser } from './decorators/current-user.decorator';
import { Public } from './decorators/public.decorator';
import type { AuthResponse } from './dto/auth-response.dto';
import { LoginDto } from './dto/login.dto';
import { RefreshDto } from './dto/refresh.dto';
import { RegisterDto } from './dto/register.dto';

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

  @Public()
  @Post('register')
  @HttpCode(HttpStatus.CREATED)
  register(@Body() dto: RegisterDto): Promise<AuthResponse> {
    return this.authService.register(dto);
  }

  @Public()
  @Post('login')
  @HttpCode(HttpStatus.OK)
  login(@Body() dto: LoginDto): Promise<AuthResponse> {
    return this.authService.login(dto);
  }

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
   * The guard has already loaded and validated this user from the database on
   * this very request, so returning it costs no second lookup.
   */
  @Get('me')
  me(@CurrentUser() user: AuthUser): AuthUser {
    return user;
  }
}
