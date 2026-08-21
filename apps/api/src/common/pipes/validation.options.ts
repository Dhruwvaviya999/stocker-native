import {
  BadRequestException,
  HttpStatus,
  type ValidationError,
  type ValidationPipeOptions,
} from '@nestjs/common';

import { ErrorCode } from '../enums/error-code.enum';
import type { ApiErrorDetail } from '../types/api-response';

/** Single message used for every validation failure, whatever the source. */
export const VALIDATION_FAILED_MESSAGE = 'Validation failed';

const UNKNOWN_CONSTRAINT_MESSAGE = 'is invalid';

/** Shape the {@link validationPipeOptions} exception factory puts on the wire. */
export interface ValidationExceptionBody {
  statusCode: number;
  code: ErrorCode.VALIDATION_ERROR;
  message: string;
  details: ApiErrorDetail[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isApiErrorDetail(value: unknown): value is ApiErrorDetail {
  return (
    isRecord(value) &&
    typeof value['field'] === 'string' &&
    Array.isArray(value['constraints']) &&
    value['constraints'].every((constraint) => typeof constraint === 'string')
  );
}

/**
 * Flattens class-validator's tree of errors into a flat list, walking
 * `children` recursively so nested objects produce dotted paths (`address.city`).
 */
export function flattenValidationErrors(
  errors: readonly ValidationError[],
  parentPath = '',
): ApiErrorDetail[] {
  const details: ApiErrorDetail[] = [];

  for (const error of errors) {
    const field = parentPath === '' ? error.property : `${parentPath}.${error.property}`;
    const constraints = error.constraints ? Object.values(error.constraints) : [];
    const children = error.children ?? [];

    if (constraints.length > 0) {
      details.push({ field, constraints });
    }
    if (children.length > 0) {
      details.push(...flattenValidationErrors(children, field));
    }
    // A node with neither constraints nor children would otherwise vanish.
    if (constraints.length === 0 && children.length === 0) {
      details.push({ field, constraints: [UNKNOWN_CONSTRAINT_MESSAGE] });
    }
  }

  return details;
}

/** Narrows an arbitrary exception body to one produced by our exception factory. */
export function isValidationExceptionBody(body: unknown): body is ValidationExceptionBody {
  return (
    isRecord(body) &&
    body['code'] === ErrorCode.VALIDATION_ERROR &&
    Array.isArray(body['details']) &&
    body['details'].every(isApiErrorDetail)
  );
}

export const validationPipeOptions: ValidationPipeOptions = {
  whitelist: true,
  forbidNonWhitelisted: true,
  transform: true,
  transformOptions: { enableImplicitConversion: true },
  // Report every broken constraint, not just the first one per property.
  stopAtFirstError: false,
  exceptionFactory: (errors: ValidationError[]): BadRequestException => {
    const body: ValidationExceptionBody = {
      statusCode: HttpStatus.BAD_REQUEST,
      code: ErrorCode.VALIDATION_ERROR,
      message: VALIDATION_FAILED_MESSAGE,
      details: flattenValidationErrors(errors),
    };
    return new BadRequestException(body);
  },
};
