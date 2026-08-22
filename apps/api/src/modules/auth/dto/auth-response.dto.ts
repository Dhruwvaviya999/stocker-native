import type { AuthUser } from '@/modules/users/dto/auth-user.dto';

/**
 * Payload returned by register, login and refresh — the raw handler return
 * value, which the global ResponseInterceptor wraps in the success envelope.
 */
export interface AuthResponse {
  user: AuthUser;
  accessToken: string;
  refreshToken: string;
  /** Access-token lifetime in SECONDS, so a client can schedule a refresh. */
  expiresIn: number;
}
