import { IsNotEmpty, IsString } from 'class-validator';

/**
 * Body for both `POST /auth/refresh` and `POST /auth/logout`.
 *
 * The token travels in the body rather than the Authorization header so both
 * routes keep working after the access token has expired — which is exactly when
 * a client needs them.
 */
export class RefreshDto {
  @IsString()
  @IsNotEmpty()
  refreshToken: string;
}
