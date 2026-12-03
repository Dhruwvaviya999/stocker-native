import { randomBytes } from 'node:crypto';

import { HttpStatus, Injectable } from '@nestjs/common';

import { AppException, ErrorCode } from '@/common';
import type { CompanyContext } from '@/modules/authz/authz.types';
import type { Permission } from '@/modules/authz/permissions';
import { CompaniesService } from '@/modules/companies/companies.service';
import {
  type CurrentUserView,
  toCompanyMembershipView,
} from '@/modules/companies/dto/company-response.dto';
import { type AuthUser, toAuthUser } from '@/modules/users/dto/auth-user.dto';
import { GlobalRole } from '@/modules/users/enums/global-role.enum';
import { UsersService } from '@/modules/users/users.service';

import type { AuthResponse, CompanyLoginResponse } from './dto/auth-response.dto';
import type { LoginDto, PlatformLoginDto } from './dto/login.dto';
import { PasswordService } from './password.service';
import { TokenService } from './token.service';

const DUMMY_PASSWORD_BYTES = 32;

const INVALID_CREDENTIALS_MESSAGE = 'Incorrect username or password.';
const ACCOUNT_DISABLED_MESSAGE = 'This account has been deactivated.';
const COMPANY_NOT_FOUND_MESSAGE = 'No company exists with that code.';
const COMPANY_INACTIVE_MESSAGE = 'This company is not active.';
const REFRESH_INVALID_MESSAGE = 'Your session is no longer valid. Please sign in again.';
const UNAUTHORIZED_MESSAGE = 'Authentication required.';

function invalidCredentials(): AppException {
  return new AppException(
    ErrorCode.AUTH_INVALID_CREDENTIALS,
    INVALID_CREDENTIALS_MESSAGE,
    HttpStatus.UNAUTHORIZED,
  );
}

function accountDisabled(): AppException {
  return new AppException(
    ErrorCode.AUTH_ACCOUNT_DISABLED,
    ACCOUNT_DISABLED_MESSAGE,
    HttpStatus.FORBIDDEN,
  );
}

/** Orchestrates the auth flows; the token and password mechanics live next door. */
@Injectable()
export class AuthService {
  /**
   * Hashed once at construction from random bytes, so it can never match a real
   * password and never appears in source.
   *
   * A login for an unknown email is compared against this instead of returning
   * early. Without it the miss answers in microseconds while a real account with
   * a wrong password takes the full bcrypt cost, and that timing gap alone tells
   * an attacker which addresses are registered.
   */
  private readonly dummyPasswordHash: Promise<string>;

  constructor(
    private readonly usersService: UsersService,
    private readonly passwordService: PasswordService,
    private readonly tokenService: TokenService,
    private readonly companiesService: CompaniesService,
  ) {
    this.dummyPasswordHash = this.passwordService.hash(
      randomBytes(DUMMY_PASSWORD_BYTES).toString('hex'),
    );
  }

  /**
   * Company login: company code + username + password.
   *
   * Checks run in a fixed order, each with its own code: unknown company, then
   * inactive company, then credentials, then a disabled account. The company
   * checks come first because a company code is not a secret (it is on the
   * shop's paperwork) and telling a user they mistyped it is genuinely useful.
   * Credentials are the opposite: an unknown username and a wrong password
   * produce the same error, and both pay for a bcrypt comparison so timing
   * cannot tell them apart either.
   */
  async login(dto: LoginDto): Promise<CompanyLoginResponse> {
    const company = await this.companiesService.findByCode(dto.companyCode);
    if (company === null) {
      throw new AppException(
        ErrorCode.AUTH_COMPANY_NOT_FOUND,
        COMPANY_NOT_FOUND_MESSAGE,
        HttpStatus.NOT_FOUND,
      );
    }
    if (!company.isActive) {
      throw new AppException(
        ErrorCode.AUTH_COMPANY_INACTIVE,
        COMPANY_INACTIVE_MESSAGE,
        HttpStatus.FORBIDDEN,
      );
    }

    const membership = await this.companiesService.findMembershipByUsername(
      company._id,
      dto.username,
    );
    const user =
      membership === null
        ? null
        : await this.usersService.findByIdWithPassword(membership.user.toString());

    const storedHash = user?.passwordHash ?? (await this.dummyPasswordHash);
    const isMatch = await this.passwordService.compare(dto.password, storedHash);

    if (membership === null || user === null || !isMatch) {
      throw invalidCredentials();
    }

    // Only after the password verifies: reporting a disabled account to someone
    // who has not proved they own it would confirm the username exists.
    if (!user.isActive || !membership.isActive) {
      throw accountDisabled();
    }

    const authUser = toAuthUser(user);
    await this.usersService.touchLastLogin(authUser.id);
    const session = await this.issueSession(authUser);

    return { ...session, company: toCompanyMembershipView(membership, company) };
  }

  /**
   * Platform login for SUPER_ADMIN accounts: platform username or email, plus
   * password.
   *
   * Any other account — including a perfectly valid company user — gets the
   * same invalid-credentials answer as a wrong password, so this endpoint does
   * not reveal which emails belong to company users.
   */
  async platformLogin(dto: PlatformLoginDto): Promise<AuthResponse> {
    const user = await this.usersService.findByPlatformIdentifierWithPassword(dto.identifier);
    const storedHash = user?.passwordHash ?? (await this.dummyPasswordHash);
    const isMatch = await this.passwordService.compare(dto.password, storedHash);

    if (user === null || !isMatch || user.globalRole !== GlobalRole.SUPER_ADMIN) {
      throw invalidCredentials();
    }
    if (!user.isActive) {
      throw accountDisabled();
    }

    const authUser = toAuthUser(user);
    await this.usersService.touchLastLogin(authUser.id);
    return this.issueSession(authUser);
  }

  /** Rotates the refresh token and mints a matching access token. */
  async refresh(rawToken: string): Promise<AuthResponse> {
    const rotated = await this.tokenService.rotate(rawToken);
    const user = await this.usersService.findById(rotated.userId);

    if (user === null) {
      // The account went away between issue and refresh; the token is now moot.
      throw new AppException(
        ErrorCode.AUTH_REFRESH_INVALID,
        REFRESH_INVALID_MESSAGE,
        HttpStatus.UNAUTHORIZED,
      );
    }
    if (!user.isActive) {
      throw accountDisabled();
    }

    const authUser = toAuthUser(user);
    const accessToken = await this.tokenService.signAccessToken(authUser.id);

    return {
      user: authUser,
      accessToken,
      refreshToken: rotated.token,
      expiresIn: this.tokenService.accessTtlSeconds(),
    };
  }

  /** Always resolves — see `TokenService.revoke`. */
  async logout(rawToken: string): Promise<void> {
    await this.tokenService.revoke(rawToken);
  }

  async getCurrentUser(userId: string): Promise<AuthUser> {
    const user = await this.usersService.findById(userId);
    if (user === null) {
      throw new AppException(
        ErrorCode.AUTH_UNAUTHORIZED,
        UNAUTHORIZED_MESSAGE,
        HttpStatus.UNAUTHORIZED,
      );
    }
    return toAuthUser(user);
  }

  /**
   * Builds the `/auth/me` payload.
   *
   * The user and permissions were both resolved by the guards on this request,
   * so the only work here is the company list — deliberately assembled rather
   * than dumped, and filtered to companies the caller can actually enter.
   *
   * `activeCompany` is matched out of that same list rather than projected from
   * the request context, which means a context the user can no longer use
   * cannot appear as active.
   */
  async getCurrentUserView(
    user: AuthUser,
    company: CompanyContext | undefined,
    permissions: ReadonlySet<Permission>,
  ): Promise<CurrentUserView> {
    const companies = await this.companiesService.listForUser(user.id);
    const activeCompany =
      company === undefined
        ? null
        : (companies.find((entry) => entry.company.id === company.id) ?? null);

    return {
      user,
      companies,
      activeCompany,
      // Sorted so the payload is stable between identical requests, which keeps
      // the client's cache from seeing a change that is only key ordering.
      permissions: [...permissions].sort(),
    };
  }

  private async issueSession(user: AuthUser): Promise<AuthResponse> {
    const [accessToken, refresh] = await Promise.all([
      this.tokenService.signAccessToken(user.id),
      this.tokenService.issueRefreshToken(user.id),
    ]);

    return {
      user,
      accessToken,
      refreshToken: refresh.token,
      expiresIn: this.tokenService.accessTtlSeconds(),
    };
  }
}
