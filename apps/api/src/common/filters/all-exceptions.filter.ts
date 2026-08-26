import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import type { Request, Response } from 'express';

import { ErrorCode, httpStatusToErrorCode } from '../enums/error-code.enum';
import { AppException } from '../exceptions/app.exception';
import { isValidationExceptionBody, VALIDATION_FAILED_MESSAGE } from '../pipes/validation.options';
import { attachRequestId } from '../request-id';
import type { ApiError, ApiErrorDetail, ApiErrorResponse } from '../types/api-response';

/** Never leak internals: this is all a client learns about a server fault. */
const GENERIC_SERVER_ERROR_MESSAGE = 'An unexpected error occurred';
const INVALID_IDENTIFIER_MESSAGE = 'Invalid identifier';
const UNKNOWN_CONSTRAINT_MESSAGE = 'is invalid';

/** MongoDB duplicate-key codes (11001 is the legacy update variant). */
const DUPLICATE_KEY_CODES: readonly number[] = [11000, 11001];

interface ResolvedError {
  status: number;
  code: ErrorCode;
  message: string;
  details?: ApiErrorDetail[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function hasName(value: unknown, name: string): value is Record<string, unknown> {
  return isRecord(value) && value['name'] === name;
}

function isDuplicateKeyError(value: unknown): value is Record<string, unknown> {
  if (!isRecord(value)) {
    return false;
  }
  const code = value['code'];
  return typeof code === 'number' && DUPLICATE_KEY_CODES.includes(code);
}

function readString(source: Record<string, unknown>, key: string): string | undefined {
  const value = source[key];
  return typeof value === 'string' ? value : undefined;
}

/**
 * `http-errors` instances (thrown by body-parser and other Express middleware)
 * expose a numeric `status`/`statusCode` without extending HttpException.
 */
function readHttpErrorStatus(value: unknown): number | undefined {
  if (!isRecord(value)) return undefined;

  for (const key of ['status', 'statusCode'] as const) {
    const candidate = value[key];
    if (
      typeof candidate === 'number' &&
      Number.isInteger(candidate) &&
      candidate >= 400 &&
      candidate <= 599
    ) {
      return candidate;
    }
  }

  return undefined;
}

/** Pulls a client-safe message out of an HttpException body (string or object). */
function extractHttpExceptionMessage(body: unknown, fallback: string): string {
  if (typeof body === 'string') {
    return body;
  }
  if (isRecord(body)) {
    const message = body['message'];
    if (typeof message === 'string') {
      return message;
    }
    if (Array.isArray(message)) {
      const parts = message.filter((entry): entry is string => typeof entry === 'string');
      if (parts.length > 0) {
        return parts.join(', ');
      }
    }
  }
  return fallback;
}

/** Turns a Mongoose ValidationError's `errors` map into wire-shaped details. */
function toMongooseValidationDetails(errors: unknown): ApiErrorDetail[] {
  if (!isRecord(errors)) {
    return [];
  }
  return Object.entries(errors).map(([key, value]): ApiErrorDetail => {
    const entry = isRecord(value) ? value : {};
    return {
      field: readString(entry, 'path') ?? key,
      constraints: [readString(entry, 'message') ?? UNKNOWN_CONSTRAINT_MESSAGE],
    };
  });
}

function toDuplicateKeyMessage(exception: Record<string, unknown>): string {
  const keyPattern = exception['keyPattern'];
  const keyValue = exception['keyValue'];
  const source = isRecord(keyPattern) ? keyPattern : isRecord(keyValue) ? keyValue : undefined;
  const fields = source === undefined ? [] : Object.keys(source);
  // Field names only — the conflicting values may be user data.
  return fields.length > 0
    ? `A record with the same ${fields.join(', ')} already exists`
    : 'A record with the same unique value already exists';
}

/**
 * Single conversion point from any thrown value to the public error envelope.
 * Registered globally so no framework or driver error ever reaches a client raw.
 */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger(AllExceptionsFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const request = ctx.getRequest<Request>();
    const response = ctx.getResponse<Response>();
    const path = request.originalUrl || request.url || '';

    // Resolved here as well as in the middleware, because a request rejected
    // before the middleware chain completed still deserves an id on its
    // failure — and `attachRequestId` returns the existing one when there is
    // one, so the two never disagree.
    const requestId = attachRequestId(request, response);

    const resolved = this.resolve(exception);
    this.log(resolved, request.method, path, exception, requestId);

    const error: ApiError = { code: resolved.code, message: resolved.message };
    if (resolved.details !== undefined && resolved.details.length > 0) {
      error.details = resolved.details;
    }

    const body: ApiErrorResponse = {
      success: false,
      error,
      timestamp: new Date().toISOString(),
      path,
      requestId,
    };

    response.status(resolved.status).json(body);
  }

  private resolve(exception: unknown): ResolvedError {
    if (exception instanceof AppException) {
      const resolved: ResolvedError = {
        status: exception.getStatus(),
        code: exception.getErrorCode(),
        message: exception.message,
      };
      const details = exception.getDetails();
      if (details !== undefined) {
        resolved.details = details;
      }
      return resolved;
    }

    if (exception instanceof HttpException) {
      return this.resolveHttpException(exception);
    }

    if (isDuplicateKeyError(exception)) {
      return {
        status: HttpStatus.CONFLICT,
        code: ErrorCode.CONFLICT,
        message: toDuplicateKeyMessage(exception),
      };
    }

    if (hasName(exception, 'ValidationError')) {
      return {
        status: HttpStatus.BAD_REQUEST,
        code: ErrorCode.VALIDATION_ERROR,
        message: VALIDATION_FAILED_MESSAGE,
        details: toMongooseValidationDetails(exception['errors']),
      };
    }

    if (hasName(exception, 'CastError')) {
      const field = readString(exception, 'path');
      return {
        status: HttpStatus.BAD_REQUEST,
        code: ErrorCode.VALIDATION_ERROR,
        message: INVALID_IDENTIFIER_MESSAGE,
        details: field === undefined ? [] : [{ field, constraints: [INVALID_IDENTIFIER_MESSAGE] }],
      };
    }

    // Express middleware (body-parser and friends) throws `http-errors` objects
    // that carry their own 4xx status but are not HttpExceptions. Without this,
    // an oversized body or an unsupported content type would surface as a 500
    // and be logged as a server fault.
    const httpErrorStatus = readHttpErrorStatus(exception);
    if (httpErrorStatus !== undefined) {
      return {
        status: httpErrorStatus,
        code: httpStatusToErrorCode(httpErrorStatus),
        message:
          httpErrorStatus >= HttpStatus.INTERNAL_SERVER_ERROR
            ? GENERIC_SERVER_ERROR_MESSAGE
            : ((exception instanceof Error ? exception.message : undefined) ??
              GENERIC_SERVER_ERROR_MESSAGE),
      };
    }

    return {
      status: HttpStatus.INTERNAL_SERVER_ERROR,
      code: ErrorCode.INTERNAL_SERVER_ERROR,
      message: GENERIC_SERVER_ERROR_MESSAGE,
    };
  }

  private resolveHttpException(exception: HttpException): ResolvedError {
    const status = exception.getStatus();
    const body = exception.getResponse();

    // Produced by our ValidationPipe exceptionFactory: keep the structured details.
    if (isValidationExceptionBody(body)) {
      return {
        status,
        code: ErrorCode.VALIDATION_ERROR,
        message: VALIDATION_FAILED_MESSAGE,
        details: body.details,
      };
    }

    const code = httpStatusToErrorCode(status);
    const message =
      status >= HttpStatus.INTERNAL_SERVER_ERROR
        ? GENERIC_SERVER_ERROR_MESSAGE
        : extractHttpExceptionMessage(body, exception.message);

    return { status, code, message };
  }

  private log(
    resolved: ResolvedError,
    method: string,
    path: string,
    exception: unknown,
    requestId: string,
  ): void {
    // The id is the whole point of the line: it is what ties this entry to the
    // one the client printed on the phone.
    const context = `[${requestId}] ${method} ${path} -> ${String(resolved.status)} ${resolved.code}`;

    if (resolved.status >= HttpStatus.INTERNAL_SERVER_ERROR) {
      const cause = exception instanceof Error ? exception.message : String(exception);
      const stack = exception instanceof Error ? exception.stack : undefined;
      this.logger.error(`${context} - ${cause}`, stack);
      return;
    }

    // Expected misses would otherwise drown the logs.
    if (resolved.status === HttpStatus.NOT_FOUND) {
      this.logger.debug(context);
      return;
    }

    this.logger.warn(`${context} - ${resolved.message}`);
  }
}
