import {
  type CallHandler,
  type CanActivate,
  type ExecutionContext,
  HttpStatus,
  Injectable,
  Logger,
  type NestInterceptor,
  SetMetadata,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import type { Request, Response } from 'express';
import { tap, type Observable } from 'rxjs';

import { ErrorCode } from '../enums/error-code.enum';
import { AppException } from '../exceptions/app.exception';

import { RateLimitStore } from './rate-limit.store';
import { RATE_LIMITS, type RateLimitName } from './rate-limit.types';

export const RATE_LIMIT_KEY = 'stocker:rate-limit';

/**
 * Applies a named policy from {@link RATE_LIMITS} to one route.
 *
 * OPT-IN, not global. A global limiter would have to be tuned for the busiest
 * legitimate endpoint, which makes it useless against the endpoints that
 * actually need protecting. Naming the route is also a review surface: adding
 * `@RateLimit('login')` to something is visible in a diff.
 */
export function RateLimit(name: RateLimitName): MethodDecorator {
  return SetMetadata(RATE_LIMIT_KEY, name);
}

/**
 * The message a throttled caller sees.
 *
 * Says nothing about which policy tripped, how many attempts remain, or whether
 * the account exists — all three would help somebody tune an attack, and none
 * helps a person who simply needs to wait.
 */
const THROTTLED_MESSAGE = 'Too many requests. Please wait a moment and try again.';

/**
 * Where the client is, for counting purposes.
 *
 * `request.ip` and NOT `X-Forwarded-For`. Express only populates `ip` from the
 * forwarded header when `trust proxy` is set, and this application does not set
 * it — so behind a proxy every caller currently counts as the proxy, and the
 * limit becomes global rather than per client. That is the SAFE direction to be
 * wrong in (it over-limits rather than under-limits), and it is fixed by
 * configuring `trust proxy` at deployment time, where the number of proxy hops
 * is actually known. Reading the header here without that configuration would
 * let any caller forge their own identity and bypass the limiter entirely.
 */
function clientKey(request: Request): string {
  return request.ip ?? request.socket.remoteAddress ?? 'unknown';
}

/**
 * Rate limiting for the abuse-sensitive routes.
 *
 * Implemented as a GUARD so the budget is spent before the handler — and
 * therefore before bcrypt, before a database round trip, and before anything
 * else expensive. A limiter that ran after the work would still return 429 and
 * would still have done the work.
 *
 * See {@link RateLimitStore} for the memory model and, more importantly, for
 * why this is not a distributed limiter.
 */
@Injectable()
export class RateLimitGuard implements CanActivate {
  private readonly logger = new Logger('RateLimit');

  private readonly enabled: boolean;

  constructor(
    private readonly reflector: Reflector,
    private readonly store: RateLimitStore,
    configService: ConfigService,
  ) {
    // Read once. A per-request config lookup for a value that cannot change is
    // work on the hot path of every route in the application.
    this.enabled = configService.getOrThrow<{ enabled: boolean }>('rateLimit').enabled;
  }

  canActivate(context: ExecutionContext): boolean {
    if (!this.enabled) return true;
    if (context.getType() !== 'http') return true;

    const name = this.reflector.getAllAndOverride<RateLimitName | undefined>(RATE_LIMIT_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (name === undefined) return true;

    const policy = RATE_LIMITS[name];
    const http = context.switchToHttp();
    const request = http.getRequest<Request>();
    const response = http.getResponse<Response>();

    const key = `${name}:${clientKey(request)}`;
    const decision = this.store.hit(key, policy.limit, policy.windowMs, Date.now());

    // Recorded on the request so the interceptor below can refund a success
    // without re-deriving the key.
    (request as Request & { stockerRateLimitKey?: string }).stockerRateLimitKey = key;

    response.setHeader('X-RateLimit-Limit', String(policy.limit));
    response.setHeader('X-RateLimit-Remaining', String(Math.max(0, decision.remaining)));

    if (decision.allowed) return true;

    response.setHeader('Retry-After', String(decision.retryAfterSeconds));

    // The POLICY name and nothing else. No email, no address, no body — a log
    // line about a login attempt must not become a record of who was trying.
    this.logger.warn(`throttled: ${policy.name}`);

    throw new AppException(ErrorCode.RATE_LIMITED, THROTTLED_MESSAGE, HttpStatus.TOO_MANY_REQUESTS);
  }
}

/**
 * Refunds the budget for a policy that counts only failures.
 *
 * The pair with the guard: the guard spends up front so the work is protected,
 * and this puts the request back when it turns out to have been legitimate.
 * Without it, six colleagues signing in correctly from one office address would
 * spend the login budget between them.
 */
@Injectable()
export class RateLimitRefundInterceptor implements NestInterceptor {
  constructor(
    private readonly reflector: Reflector,
    private readonly store: RateLimitStore,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') return next.handle();

    const name = this.reflector.getAllAndOverride<RateLimitName | undefined>(RATE_LIMIT_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (name === undefined || RATE_LIMITS[name].countSuccesses) return next.handle();

    const request = context
      .switchToHttp()
      .getRequest<Request & { stockerRateLimitKey?: string }>();

    return next.handle().pipe(
      tap({
        next: () => {
          const key = request.stockerRateLimitKey;
          if (key !== undefined) this.store.refund(key);
        },
        // A failure keeps its hit. That is the whole point.
        error: () => undefined,
      }),
    );
  }
}
