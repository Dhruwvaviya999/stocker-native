export {
  apiClient,
  apiDelete,
  apiGet,
  apiPatch,
  apiPost,
  apiPut,
  clearAuthTokenProvider,
  clearUnauthorizedHandler,
  setAuthTokenProvider,
  setUnauthorizedHandler,
} from './client';
export type { TokenProvider, UnauthorizedHandler } from './client';

export { ApiError, getUserMessage, normalizeError } from './errors';
export type { ApiErrorOptions } from './errors';
