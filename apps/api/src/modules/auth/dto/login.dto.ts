import { Transform, type TransformFnParams } from 'class-transformer';
import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

import { COMPANY_CODE_MAX_LENGTH } from '@/modules/companies/schemas/company.schema';
import { USERNAME_MAX_LENGTH } from '@/modules/companies/schemas/company-membership.schema';

/** RFC 5321 caps a forward-path at 254 characters; usernames are far shorter. */
const MAX_IDENTIFIER_LENGTH = 254;

function upper({ value }: TransformFnParams): unknown {
  return typeof value === 'string' ? value.trim().toUpperCase() : value;
}

function lower({ value }: TransformFnParams): unknown {
  return typeof value === 'string' ? value.trim().toLowerCase() : value;
}

/**
 * Company login: company code + username + password.
 *
 * Only presence and length are validated — never the format rules a code or
 * username is created with. A login form that echoed those rules back would
 * publish them, and a value that cannot exist simply fails to match.
 *
 * The password is never checked against the strength policy either: an account
 * created under an older policy must still be able to sign in.
 */
export class LoginDto {
  @Transform(upper)
  @IsString()
  @IsNotEmpty()
  @MaxLength(COMPANY_CODE_MAX_LENGTH)
  companyCode: string;

  @Transform(lower)
  @IsString()
  @IsNotEmpty()
  @MaxLength(USERNAME_MAX_LENGTH)
  username: string;

  @IsString()
  @IsNotEmpty()
  password: string;
}

/** Platform (SUPER_ADMIN) login: a platform username or an email, plus password. */
export class PlatformLoginDto {
  @Transform(lower)
  @IsString()
  @IsNotEmpty()
  @MaxLength(MAX_IDENTIFIER_LENGTH)
  identifier: string;

  @IsString()
  @IsNotEmpty()
  password: string;
}
