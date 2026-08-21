import {
  type CallHandler,
  type ExecutionContext,
  Injectable,
  type NestInterceptor,
} from '@nestjs/common';
import type { Request } from 'express';
import { map, type Observable } from 'rxjs';

import type { ApiSuccessResponse } from '../types/api-response';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** Detects a payload that is already a success envelope, to avoid double wrapping. */
function isApiSuccessResponse(value: unknown): value is ApiSuccessResponse<unknown> {
  return (
    isRecord(value) &&
    value['success'] === true &&
    'data' in value &&
    typeof value['timestamp'] === 'string' &&
    typeof value['path'] === 'string'
  );
}

/**
 * Wraps every successful controller return value in the standard envelope.
 * Registered globally, so controllers stay free of transport concerns.
 */
@Injectable()
export class ResponseInterceptor<T = unknown> implements NestInterceptor<
  T,
  ApiSuccessResponse<T> | ApiSuccessResponse<unknown>
> {
  intercept(
    context: ExecutionContext,
    next: CallHandler<T>,
  ): Observable<ApiSuccessResponse<T> | ApiSuccessResponse<unknown>> {
    const request = context.switchToHttp().getRequest<Request>();
    // originalUrl keeps the global prefix that `url` loses inside sub-routers.
    const path = request.originalUrl || request.url || '';

    return next.handle().pipe(
      map((data: T): ApiSuccessResponse<T> | ApiSuccessResponse<unknown> => {
        if (isApiSuccessResponse(data)) {
          return data;
        }
        const envelope: ApiSuccessResponse<T | null> = {
          success: true,
          // A handler that returns nothing (a 204-style delete) would otherwise
          // produce `data: undefined`, which JSON.stringify drops entirely —
          // leaving an envelope with no `data` key at all. Clients detect the
          // envelope by that key, so it must always be present.
          data: data === undefined ? null : data,
          timestamp: new Date().toISOString(),
          path,
        };
        return envelope;
      }),
    );
  }
}
