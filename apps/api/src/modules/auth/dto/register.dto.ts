import { Transform, type TransformFnParams } from 'class-transformer';
import { IsEmail, IsNotEmpty, IsString, MaxLength } from 'class-validator';

import { IsUsablePassword } from './password-policy';

const MAX_NAME_LENGTH = 120;
/** RFC 5321 caps a forward-path at 254 characters. */
const MAX_EMAIL_LENGTH = 254;

/**
 * Registration payload.
 *
 * There is deliberately NO role property of any kind. The global ValidationPipe
 * runs with `forbidNonWhitelisted: true`, so a request carrying `role`,
 * `globalRole` or `companyId` is rejected with a 400 before it reaches a
 * service — and even if such a field were stripped instead, AuthService takes
 * the global role from `DEFAULT_GLOBAL_ROLE` and never from this DTO.
 *
 * Company authority is not reachable from here at all: it requires a membership,
 * which only a caller holding `company:manage_users` in that company can create.
 */
export class RegisterDto {
  @Transform(({ value }: TransformFnParams): unknown =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @IsNotEmpty()
  @MaxLength(MAX_NAME_LENGTH)
  name: string;

  @Transform(({ value }: TransformFnParams): unknown =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  )
  @IsEmail()
  @MaxLength(MAX_EMAIL_LENGTH)
  email: string;

  /**
   * Length-first, and bounded by what bcrypt can actually store.
   *
   * See `password-policy.ts` — the previous rule accepted `Passw0rd` while
   * rejecting a four-word passphrase, and allowed 128 characters of which
   * bcrypt would silently keep 72.
   */
  @IsUsablePassword()
  password: string;
}
