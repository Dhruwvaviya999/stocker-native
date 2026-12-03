import { Transform, Type, type TransformFnParams } from 'class-transformer';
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
  ValidateNested,
} from 'class-validator';

import { IsUsablePassword } from '@/modules/auth/dto/password-policy';

import {
  COMPANY_CODE_MAX_LENGTH,
  COMPANY_CODE_MIN_LENGTH,
  COMPANY_CODE_PATTERN,
  COMPANY_NAME_MAX_LENGTH,
} from '../schemas/company.schema';
import { CompanyRole } from '../enums/company-role.enum';

/** RFC 5321 caps a forward-path at 254 characters. */
const MAX_EMAIL_LENGTH = 254;
const MAX_PERSON_NAME_LENGTH = 120;

const CODE_MESSAGE =
  'Company code must be letters and digits, starting with a letter, e.g. "STEP".';

function trimmed({ value }: TransformFnParams): unknown {
  return typeof value === 'string' ? value.trim() : value;
}

/** Empty strings become `undefined`, so an optional email left blank is "none". */
function optionalEmail({ value }: TransformFnParams): unknown {
  if (typeof value !== 'string') return value;
  const normalized = value.trim().toLowerCase();
  return normalized === '' ? undefined : normalized;
}

function normalizedCode({ value }: TransformFnParams): unknown {
  return typeof value === 'string' ? value.trim().toUpperCase() : value;
}

/**
 * A new company user, as an administrator types it in.
 *
 * There is deliberately NO username field: usernames are generated server-side
 * from the role (`admin01`, `staff03`) so they are predictable for the shop and
 * never collide. There is no global-role field either — company users are
 * always MEMBER on the platform.
 */
export class NewCompanyUserDto {
  @Transform(trimmed)
  @IsString()
  @IsNotEmpty()
  @MaxLength(MAX_PERSON_NAME_LENGTH)
  name: string;

  @IsUsablePassword()
  password: string;

  @IsOptional()
  @Transform(optionalEmail)
  @IsEmail()
  @MaxLength(MAX_EMAIL_LENGTH)
  email?: string;
}

/**
 * Creating a company is a PLATFORM operation (`platform:company_create`), so
 * this is only ever submitted by a SUPER_ADMIN.
 *
 * The first administrator is created in the same request: a company with no
 * ADMIN cannot be administered by anyone, and the only role that could fix it
 * is the one that is missing. They always become `admin01`.
 */
export class CreateCompanyDto {
  @Transform(trimmed)
  @IsString()
  @IsNotEmpty()
  @MaxLength(COMPANY_NAME_MAX_LENGTH)
  name: string;

  @Transform(normalizedCode)
  @IsString()
  @MinLength(COMPANY_CODE_MIN_LENGTH)
  @MaxLength(COMPANY_CODE_MAX_LENGTH)
  @Matches(COMPANY_CODE_PATTERN, { message: CODE_MESSAGE })
  code: string;

  @ValidateNested()
  @Type(() => NewCompanyUserDto)
  admin: NewCompanyUserDto;
}

/**
 * Company settings a company ADMIN may change (`company:update`).
 *
 * `code` is absent on purpose: every member types it at login, so changing it
 * locks the whole shop out until somebody tells them. `isActive` is absent too —
 * suspending a tenant is a platform decision.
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
 * Creates a user directly inside the company in context.
 *
 * `role` is typed as CompanyRole, so SUPER_ADMIN is not even expressible. The
 * username is generated from it and returned in the response.
 */
export class CreateMemberDto extends NewCompanyUserDto {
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

/** An administrator setting a new password for a member. */
export class ResetMemberPasswordDto {
  @IsUsablePassword()
  password: string;
}
