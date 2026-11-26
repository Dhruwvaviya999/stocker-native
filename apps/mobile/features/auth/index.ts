/**
 * Public surface of the auth slice.
 *
 * `AuthTokens` is re-exported from the storage module rather than redeclared:
 * there is one definition of a credential pair, and it lives with the only code
 * allowed to persist it.
 */

export type { AuthTokens } from '@/lib/auth';

export {
  loginSchema,
  passwordSchema,
  platformLoginSchema,
  type LoginValues,
  type PlatformLoginValues,
} from './schemas';
export {
  installAuthInterceptors,
  revalidateSession,
  selectCompany,
  syncCompanyContext,
} from './session';
export {
  authResponseSchema,
  authUserSchema,
  companyLoginResponseSchema,
  currentUserSchema,
  globalRoleSchema,
  type AuthResponse,
  type AuthUser,
  type CompanyLoginResponse,
  type CurrentUser,
  type GlobalRole,
} from './types';
export {
  useAuthBootstrap,
  useLogin,
  useLogout,
  usePlatformLogin,
  useSessionRevalidation,
  type AuthMutationResult,
} from './use-auth';
