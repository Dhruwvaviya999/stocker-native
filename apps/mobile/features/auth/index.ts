/**
 * Public surface of the auth slice.
 *
 * `AuthTokens` is re-exported from the storage module rather than redeclared:
 * there is one definition of a credential pair, and it lives with the only code
 * allowed to persist it.
 */

export type { AuthTokens } from '@/lib/auth';

export { loginSchema, registerSchema, type LoginValues, type RegisterValues } from './schemas';
export {
  installAuthInterceptors,
  revalidateSession,
  selectCompany,
  syncCompanyContext,
} from './session';
export {
  authResponseSchema,
  authUserSchema,
  currentUserSchema,
  globalRoleSchema,
  type AuthResponse,
  type AuthUser,
  type CurrentUser,
  type GlobalRole,
} from './types';
export {
  useAuthBootstrap,
  useLogin,
  useLogout,
  useRegister,
  useSessionRevalidation,
  type AuthMutationResult,
} from './use-auth';
