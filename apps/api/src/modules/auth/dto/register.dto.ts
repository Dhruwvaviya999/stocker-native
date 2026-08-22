import { Transform, type TransformFnParams } from 'class-transformer';
import { IsEmail, IsNotEmpty, IsString, Matches, MaxLength, MinLength } from 'class-validator';

const MAX_NAME_LENGTH = 120;
/** RFC 5321 caps a forward-path at 254 characters. */
const MAX_EMAIL_LENGTH = 254;
const MIN_PASSWORD_LENGTH = 8;
const MAX_PASSWORD_LENGTH = 128;

/** At least one lowercase letter, one uppercase letter and one digit. */
const PASSWORD_PATTERN = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d).+$/;
const PASSWORD_MESSAGE =
  'Password must contain at least one lowercase letter, one uppercase letter and one number.';

/**
 * Registration payload.
 *
 * There is deliberately NO `role` property. The global ValidationPipe runs with
 * `forbidNonWhitelisted: true`, so a request that carries `role` is rejected with
 * a 400 before it reaches a service — and even if it were stripped instead,
 * AuthService takes the role from `DEFAULT_PUBLIC_ROLE` and never from this DTO.
 * Adding a `role` field here would open privilege escalation on a public route.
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

  @IsString()
  @MinLength(MIN_PASSWORD_LENGTH)
  @MaxLength(MAX_PASSWORD_LENGTH)
  @Matches(PASSWORD_PATTERN, { message: PASSWORD_MESSAGE })
  password: string;
}
