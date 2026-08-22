/**
 * Public surface of the auth slice.
 *
 * `AuthTokens` is re-exported from the storage module rather than redeclared:
 * there is one definition of a credential pair, and it lives with the only code
 * allowed to persist it.
 */

export type { AuthTokens } from '@/lib/auth';

export { loginSchema, registerSchema, type LoginValues, type RegisterValues } from './schemas';
export { installAuthInterceptors } from './session';
export {
  authResponseSchema,
  authUserSchema,
  userRoleSchema,
  type AuthResponse,
  type AuthUser,
  type UserRole,
} from './types';
export {
  useAuthBootstrap,
  useLogin,
  useLogout,
  useRegister,
  type AuthMutationResult,
} from './use-auth';
