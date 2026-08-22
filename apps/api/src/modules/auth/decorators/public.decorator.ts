import { type CustomDecorator, SetMetadata } from '@nestjs/common';

export const IS_PUBLIC_KEY = 'auth:isPublic';

/**
 * Opts a route (or a whole controller) out of the globally registered
 * {@link JwtAuthGuard}. Authentication is on by default, so forgetting this
 * decorator fails closed — a route is never accidentally left open.
 */
export const Public = (): CustomDecorator<string> => SetMetadata(IS_PUBLIC_KEY, true);
