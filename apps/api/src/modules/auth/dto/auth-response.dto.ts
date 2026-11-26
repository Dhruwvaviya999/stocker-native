import type { CompanyMembershipView } from '@/modules/companies/dto/company-response.dto';
import type { AuthUser } from '@/modules/users/dto/auth-user.dto';

/**
 * Payload returned by platform login and refresh — the raw handler return
 * value, which the global ResponseInterceptor wraps in the success envelope.
 */
export interface AuthResponse {
  user: AuthUser;
  accessToken: string;
  refreshToken: string;
  /** Access-token lifetime in SECONDS, so a client can schedule a refresh. */
  expiresIn: number;
}

/**
 * Company login also names the company and membership the person signed into,
 * so the client can make it the active company without asking.
 *
 * The tokens themselves are NOT company-bound — they identify the user, and
 * each request still names its company and passes the membership check.
 */
export interface CompanyLoginResponse extends AuthResponse {
  company: CompanyMembershipView;
}
