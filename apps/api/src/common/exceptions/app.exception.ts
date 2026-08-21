import { HttpException, HttpStatus } from '@nestjs/common';

import { ErrorCode } from '../enums/error-code.enum';
import type { ApiErrorDetail } from '../types/api-response';

/** Body carried by an {@link AppException}, readable by the global filter. */
export interface AppExceptionBody {
  statusCode: number;
  code: ErrorCode;
  message: string;
  details?: ApiErrorDetail[];
}

function buildBody(
  code: ErrorCode,
  message: string,
  status: HttpStatus,
  details: ApiErrorDetail[] | undefined,
): AppExceptionBody {
  const body: AppExceptionBody = { statusCode: status, code, message };
  if (details !== undefined) {
    body.details = details;
  }
  return body;
}

/**
 * Base class for every domain error in the application.
 *
 * Carrying the {@link ErrorCode} on the exception itself lets a service state
 * its own failure semantics instead of leaving the exception filter to infer
 * them from an HTTP status.
 */
export class AppException extends HttpException {
  readonly code: ErrorCode;
  readonly details: ApiErrorDetail[] | undefined;

  constructor(code: ErrorCode, message: string, status: HttpStatus, details?: ApiErrorDetail[]) {
    super(buildBody(code, message, status, details), status);
    this.code = code;
    this.details = details;
  }

  getErrorCode(): ErrorCode {
    return this.code;
  }

  getDetails(): ApiErrorDetail[] | undefined {
    return this.details;
  }
}
