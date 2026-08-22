import { randomBytes } from 'node:crypto';

import { HttpStatus, Injectable } from '@nestjs/common';

import { AppException, ErrorCode } from '@/common';
import type { CompanyContext } from '@/modules/authz/authz.types';
import type { Permission } from '@/modules/authz/permissions';
import { CompaniesService } from '@/modules/companies/companies.service';
import type { CurrentUserView } from '@/modules/companies/dto/company-response.dto';
import { type AuthUser, toAuthUser } from '@/modules/users/dto/auth-user.dto';
import { DEFAULT_GLOBAL_ROLE } from '@/modules/users/enums/global-role.enum';
import type { UserDocument } from '@/modules/users/schemas/user.schema';
import { UsersService } from '@/modules/users/users.service';

import type { AuthResponse } from './dto/auth-response.dto';
import type { LoginDto } from './dto/login.dto';
import type { RegisterDto } from './dto/register.dto';
import { PasswordService } from './password.service';
import { TokenService } from './token.service';

/** MongoDB's duplicate-key error code. */
const DUPLICATE_KEY_ERROR_CODE = 11000;

const DUMMY_PASSWORD_BYTES = 32;

const INVALID_CREDENTIALS_MESSAGE = 'Incorrect email or password.';
const ACCOUNT_DISABLED_MESSAGE = 'This account has been disabled.';
const EMAIL_EXISTS_MESSAGE = 'An account with this email already exists.';
const REFRESH_INVALID_MESSAGE = 'Your session is no longer valid. Please sign in again.';
const UNAUTHORIZED_MESSAGE = 'Authentication required.';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isDuplicateKeyError(value: unknown): boolean {
  return isRecord(value) && value['code'] === DUPLICATE_KEY_ERROR_CODE;
}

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

function emailExists(): AppException {
  return new AppException(ErrorCode.AUTH_EMAIL_EXISTS, EMAIL_EXISTS_MESSAGE, HttpStatus.CONFLICT);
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

  /** Creates the account and signs it straight in. */
  async register(dto: RegisterDto): Promise<AuthResponse> {
    // Cheap indexed pre-check so the common duplicate does not pay for a hash.
    // It is not the real defence — the unique index and the catch below are.
    if (await this.usersService.existsByEmail(dto.email)) {
      throw emailExists();
    }

    const passwordHash = await this.passwordService.hash(dto.password);
    const user = await this.createUser(dto, passwordHash);

    return this.issueSession(toAuthUser(user));
  }

  async login(dto: LoginDto): Promise<AuthResponse> {
    const user = await this.usersService.findByEmailWithPassword(dto.email);
    const storedHash = user?.passwordHash ?? (await this.dummyPasswordHash);
    const isMatch = await this.passwordService.compare(dto.password, storedHash);

    // One exception for both branches: a client can never learn whether the
    // email exists or only the password was wrong.
    if (user === null || !isMatch) {
      throw invalidCredentials();
    }

    // Checked only after the password verifies. Reporting a disabled account to
    // someone who did not prove they own it would turn this route into an email
    // oracle.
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

  private async createUser(dto: RegisterDto, passwordHash: string): Promise<UserDocument> {
    try {
      return await this.usersService.create({
        name: dto.name,
        email: dto.email,
        passwordHash,
        // The global role is a server decision, taken from the constant and
        // never from the request. RegisterDto has no `globalRole` property
        // precisely so that a client sending one is rejected rather than obeyed.
        //
        // Company authority is a separate axis entirely and is NOT granted here:
        // a freshly registered account belongs to no company until somebody with
        // `company:manage_users` adds it to one.
        globalRole: DEFAULT_GLOBAL_ROLE,
      });
    } catch (error: unknown) {
      // The unique index is the authority: two simultaneous registrations for
      // the same address both pass the pre-check, and exactly one lands here.
      if (isDuplicateKeyError(error)) {
        throw emailExists();
      }
      throw error;
    }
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
