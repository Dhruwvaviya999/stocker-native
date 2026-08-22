import { Transform, type TransformFnParams } from 'class-transformer';
import { IsEmail, IsNotEmpty, IsString, MaxLength } from 'class-validator';

/** RFC 5321 caps a forward-path at 254 characters. */
const MAX_EMAIL_LENGTH = 254;

export class LoginDto {
  @Transform(({ value }: TransformFnParams): unknown =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  )
  @IsEmail()
  @MaxLength(MAX_EMAIL_LENGTH)
  email: string;

  /**
   * Presence only — never the registration strength rules. An account created
   * under an older policy must still be able to sign in, and echoing the current
   * policy back on a failed login would publish it to anyone with a login form.
   */
  @IsString()
  @IsNotEmpty()
  password: string;
}
