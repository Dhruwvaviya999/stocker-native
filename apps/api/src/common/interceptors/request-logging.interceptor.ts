import {
  type CallHandler,
  type ExecutionContext,
  HttpStatus,
  Injectable,
  Logger,
  type NestInterceptor,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { tap, type Observable } from 'rxjs';

import { readRequestId } from '../request-id';

/**
 * One line per request: what was asked, what came back, and how long it took.
 *
 * WHAT IT LOGS, and nothing else:
 *
 *   request id · method · route · status · duration
 *
 * WHAT IT DOES NOT LOG, deliberately and permanently: the Authorization header,
 * the request body, the response body, query strings, the company id, or
 * anything else a customer, an employee or an auditor would object to finding
 * in a log file. A password reset body and a stock adjustment body are equally
 * unwelcome — the first is a credential and the second is business data, and
 * neither is needed to diagnose a slow or failing route.
 *
 * The ROUTE is logged, not the URL. `/api/v1/products/:id` groups; the
 * URL with a real id in it does not, and a document id is a small piece of
 * customer data that has no reason to be here.
 *
 * Errors are NOT logged here. `AllExceptionsFilter` already logs every failure
 * with its code and its cause, and duplicating that would double every error in
 * the file while making the two lines disagree about the status.
 */
@Injectable()
export class RequestLoggingInterceptor implements NestInterceptor {
  private readonly logger = new Logger('Request');

  /**
   * Anything slower than this is logged at `warn` instead of `debug`.
   *
   * Two seconds is not a promise about performance — it is the point at which a
   * request is worth a second look, and it is deliberately well above what a
   * healthy report aggregation costs.
   */
  private static readonly SLOW_MS = 2_000;

  /** The liveness probe, which uptime monitors hit constantly. */
  private static readonly QUIET_PATHS: readonly string[] = ['/health'];

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') return next.handle();

    const http = context.switchToHttp();
    const request = http.getRequest<Request>();
    const response = http.getResponse<Response>();

    const startedAt = Date.now();

    return next.handle().pipe(
      tap({
        next: () => {
          this.write(request, response.statusCode, Date.now() - startedAt);
        },
        // The filter turns the error into a status and logs the reason; all that
        // is added here is the duration, which the filter cannot know.
        error: () => {
          this.write(request, response.statusCode, Date.now() - startedAt, true);
        },
      }),
    );
  }

  private write(request: Request, status: number, durationMs: number, failed = false): void {
    const route = this.routeOf(request);

    if (!failed && RequestLoggingInterceptor.QUIET_PATHS.includes(route)) return;

    const line = `${request.method} ${route} ${String(status)} ${String(durationMs)}ms [${
      readRequestId(request) ?? 'no-id'
    }]`;

    if (failed || status >= HttpStatus.INTERNAL_SERVER_ERROR) {
      // The filter has already said WHY; this says how long it took to say so.
      this.logger.debug(line);
      return;
    }

    if (durationMs >= RequestLoggingInterceptor.SLOW_MS) {
      this.logger.warn(`${line} (slow)`);
      return;
    }

    this.logger.debug(line);
  }

  /**
   * The route PATTERN where Express knows one, and the path otherwise.
   *
   * Falls back to the path with any document id replaced, so a log file cannot
   * accumulate identifiers even when the pattern is unavailable.
   */
  private routeOf(request: Request): string {
    const pattern = (request.route as { path?: string } | undefined)?.path;
    if (typeof pattern === 'string' && pattern !== '') {
      return `${request.baseUrl}${pattern}`;
    }

    const path = (request.originalUrl || request.url || '').split('?')[0] ?? '';
    return path.replace(/\/[0-9a-f]{24}(?=\/|$)/gi, '/:id');
  }
}
