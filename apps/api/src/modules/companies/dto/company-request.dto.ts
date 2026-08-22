import { Transform, type TransformFnParams } from 'class-transformer';
import {
  IsBoolean,
  IsEmail,
  IsEnum,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';

import {
  COMPANY_NAME_MAX_LENGTH,
  COMPANY_SLUG_MAX_LENGTH,
  COMPANY_SLUG_MIN_LENGTH,
  COMPANY_SLUG_PATTERN,
} from '../schemas/company.schema';
import { CompanyRole } from '../enums/company-role.enum';

/** RFC 5321 caps a forward-path at 254 characters. */
const MAX_EMAIL_LENGTH = 254;

const SLUG_MESSAGE =
  'Slug must be lowercase letters, numbers and single hyphens, e.g. "acme-trading".';

function trimmed({ value }: TransformFnParams): unknown {
  return typeof value === 'string' ? value.trim() : value;
}

function normalizedEmail({ value }: TransformFnParams): unknown {
  return typeof value === 'string' ? value.trim().toLowerCase() : value;
}

function normalizedSlug({ value }: TransformFnParams): unknown {
  return typeof value === 'string' ? value.trim().toLowerCase() : value;
}

/**
 * Creating a company is a PLATFORM operation (`platform:company_create`), so
 * this is only ever submitted by a SUPER_ADMIN.
 *
 * `adminEmail` is what makes creation useful rather than a dead end: a company
 * with no administrator cannot be administered by anyone, and the only role
 * that could fix it is the one that is missing. Seeding the first ADMIN in the
 * same operation is the documented bootstrap path from section 14.
 */
export class CreateCompanyDto {
  @Transform(trimmed)
  @IsString()
  @IsNotEmpty()
  @MaxLength(COMPANY_NAME_MAX_LENGTH)
  name: string;

  /** Optional — derived from `name` when omitted. See `CompaniesService.create`. */
  @IsOptional()
  @Transform(normalizedSlug)
  @IsString()
  @MinLength(COMPANY_SLUG_MIN_LENGTH)
  @MaxLength(COMPANY_SLUG_MAX_LENGTH)
  @Matches(COMPANY_SLUG_PATTERN, { message: SLUG_MESSAGE })
  slug?: string;

  /**
   * Email of an EXISTING user to install as the company's first ADMIN.
   *
   * Deliberately an email rather than a user id: an id would have to be
   * discovered from somewhere, and the only way to discover one is an endpoint
   * that enumerates users. There is no such endpoint, and there should not be.
   */
  @Transform(normalizedEmail)
  @IsEmail()
  @MaxLength(MAX_EMAIL_LENGTH)
  adminEmail: string;
}

/**
 * Company settings a company ADMIN may change (`company:update`).
 *
 * `slug` is absent on purpose. It is the company's stable identifier; letting it
 * change would break every reference held elsewhere for no real benefit.
 * `isActive` is absent too — suspending a tenant is a platform decision, not one
 * a company's own administrator should be able to take by accident.
 */
export class UpdateCompanyDto {
  @IsOptional()
  @Transform(trimmed)
  @IsString()
  @IsNotEmpty()
  @MaxLength(COMPANY_NAME_MAX_LENGTH)
  name?: string;
}

/**
 * Adds an existing user to a company.
 *
 * There is no user creation here and no invitation email — section 15 defers
 * both. The person must already have registered; an administrator then grants
 * them access to this company at a chosen role.
 */
export class AddMemberDto {
  @Transform(normalizedEmail)
  @IsEmail()
  @MaxLength(MAX_EMAIL_LENGTH)
  email: string;

  /**
   * Typed as CompanyRole, so SUPER_ADMIN is not even expressible — the enum has
   * no such member. A request naming it fails validation rather than being
   * silently downgraded, which is the honest outcome.
   */
  @IsEnum(CompanyRole)
  role: CompanyRole;
}

/** Changes an existing member's role or access. Both fields optional; at least one required. */
export class UpdateMemberDto {
  @IsOptional()
  @IsEnum(CompanyRole)
  role?: CompanyRole;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}
