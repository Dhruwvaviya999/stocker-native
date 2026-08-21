import { HttpStatus } from '@nestjs/common';

/**
 * Stable, transport-agnostic error identifiers returned to clients.
 * Values are part of the public wire contract: never rename, only add.
 */
export enum ErrorCode {
  VALIDATION_ERROR = 'VALIDATION_ERROR',
  BAD_REQUEST = 'BAD_REQUEST',
  UNAUTHORIZED = 'UNAUTHORIZED',
  FORBIDDEN = 'FORBIDDEN',
  NOT_FOUND = 'NOT_FOUND',
  CONFLICT = 'CONFLICT',
  UNPROCESSABLE_ENTITY = 'UNPROCESSABLE_ENTITY',
  RATE_LIMITED = 'RATE_LIMITED',
  INTERNAL_SERVER_ERROR = 'INTERNAL_SERVER_ERROR',
  SERVICE_UNAVAILABLE = 'SERVICE_UNAVAILABLE',
}

const STATUS_TO_ERROR_CODE: ReadonlyMap<number, ErrorCode> = new Map<number, ErrorCode>([
  [HttpStatus.BAD_REQUEST, ErrorCode.BAD_REQUEST],
  [HttpStatus.UNAUTHORIZED, ErrorCode.UNAUTHORIZED],
  [HttpStatus.FORBIDDEN, ErrorCode.FORBIDDEN],
  [HttpStatus.NOT_FOUND, ErrorCode.NOT_FOUND],
  [HttpStatus.CONFLICT, ErrorCode.CONFLICT],
  [HttpStatus.UNPROCESSABLE_ENTITY, ErrorCode.UNPROCESSABLE_ENTITY],
  [HttpStatus.TOO_MANY_REQUESTS, ErrorCode.RATE_LIMITED],
  [HttpStatus.INTERNAL_SERVER_ERROR, ErrorCode.INTERNAL_SERVER_ERROR],
  [HttpStatus.BAD_GATEWAY, ErrorCode.SERVICE_UNAVAILABLE],
  [HttpStatus.SERVICE_UNAVAILABLE, ErrorCode.SERVICE_UNAVAILABLE],
  [HttpStatus.GATEWAY_TIMEOUT, ErrorCode.SERVICE_UNAVAILABLE],
]);

/**
 * Maps an HTTP status onto its canonical {@link ErrorCode}.
 * Unmapped 5xx collapse to INTERNAL_SERVER_ERROR, unmapped 4xx to BAD_REQUEST;
 * anything outside the error range is treated as a server fault because a
 * non-error status should never have reached the exception filter.
 */
export function httpStatusToErrorCode(status: number): ErrorCode {
  const mapped = STATUS_TO_ERROR_CODE.get(status);
  if (mapped !== undefined) {
    return mapped;
  }
  if (status >= HttpStatus.INTERNAL_SERVER_ERROR) {
    return ErrorCode.INTERNAL_SERVER_ERROR;
  }
  if (status >= HttpStatus.BAD_REQUEST) {
    return ErrorCode.BAD_REQUEST;
  }
  return ErrorCode.INTERNAL_SERVER_ERROR;
}
