import { HttpStatus, Injectable, type NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';

import { ErrorCode } from '../enums/error-code.enum';
import { AppException } from '../exceptions/app.exception';

/**
 * Refuses any request carrying a MongoDB operator as a property NAME.
 *
 * ======================= WHY THIS EXISTS =======================
 * The application already assembles every filter field by field from validated
 * DTO properties, and never hands a request object to Mongoose. That is the
 * real defence and it is unchanged.
 *
 * This is the second layer, and it was added because of something the Phase 11
 * audit actually found rather than something a checklist suggested. A body of
 * `{ "name": { "$ne": null } }` was answered with 201, not 400: the global
 * ValidationPipe runs with `enableImplicitConversion: true`, so for a property
 * whose reflected type is `String` class-transformer stringifies the object to
 * the literal `"[object Object]"`, which then satisfies `@IsString()`,
 * `@IsNotEmpty()` and every length rule.
 *
 * Nothing was injected — the operator never reached a query — but the request
 * was ACCEPTED when it should have been refused, and the only thing standing
 * between that payload and a filter was an accident of coercion order. An
 * accident is not a control. If a future DTO ever types a field as an object,
 * the accident stops applying and nothing else would catch it.
 *
 * REJECTS RATHER THAN STRIPS. Silently removing a key changes what the caller
 * asked for and answers 200 to a request the server did not honour; a client
 * cannot tell the difference between "applied" and "quietly discarded". A 400
 * is unambiguous, and no legitimate client sends these names.
 * ==============================================================
 */

/** Message shown to the caller. Names the rule, not the internals. */
const REJECTED_MESSAGE = 'Request contains a property name that is not allowed.';

/**
 * Depth and size ceilings.
 *
 * A recursive walk over attacker-supplied JSON is itself a denial-of-service
 * surface: deeply nested arrays are cheap to send and expensive to traverse.
 * The body limit in `main.ts` already bounds the total bytes; these bound the
 * SHAPE, so a 256 KB body of nested single-element arrays cannot spend the
 * event loop here.
 *
 * Exceeding either is treated as a refusal, not as a pass. A payload this app
 * cannot fully inspect is a payload it does not accept.
 */
const MAX_DEPTH = 12;
const MAX_NODES = 20_000;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Whether a property NAME is one MongoDB would read as an instruction.
 *
 * `$`-prefixed is the operator namespace (`$ne`, `$gt`, `$where`, `$expr`).
 * A dot is the path separator — `{"a.b": 1}` addresses a nested field, which is
 * how an update payload reaches somewhere it was not meant to.
 */
export function isDangerousKey(key: string): boolean {
  return key.startsWith('$') || key.includes('.');
}

export type PayloadVerdict = 'ok' | 'dangerous-key' | 'too-complex';

/**
 * Walks a decoded payload iteratively.
 *
 * Iterative rather than recursive on purpose: recursion on attacker-controlled
 * nesting is a stack-overflow crash, which is a denial of service written as a
 * convenience.
 */
export function inspectPayload(root: unknown): PayloadVerdict {
  const stack: { value: unknown; depth: number }[] = [{ value: root, depth: 0 }];
  let nodes = 0;

  while (stack.length > 0) {
    const entry = stack.pop();
    if (entry === undefined) break;

    nodes += 1;
    if (nodes > MAX_NODES || entry.depth > MAX_DEPTH) return 'too-complex';

    const { value, depth } = entry;

    if (Array.isArray(value)) {
      for (const item of value) stack.push({ value: item, depth: depth + 1 });
      continue;
    }

    if (isPlainObject(value)) {
      for (const [key, child] of Object.entries(value)) {
        if (isDangerousKey(key)) return 'dangerous-key';
        stack.push({ value: child, depth: depth + 1 });
      }
    }
  }

  return 'ok';
}

@Injectable()
export class PayloadGuardMiddleware implements NestMiddleware {
  use(request: Request, _response: Response, next: NextFunction): void {
    // Both halves of the request. A query string is parsed into nested objects
    // by Express, so `?search[$ne]=` arrives here as `{ search: { $ne: '' } }`.
    for (const payload of [request.body, request.query]) {
      const verdict = inspectPayload(payload);

      if (verdict === 'dangerous-key') {
        throw new AppException(
          ErrorCode.VALIDATION_ERROR,
          REJECTED_MESSAGE,
          HttpStatus.BAD_REQUEST,
        );
      }

      if (verdict === 'too-complex') {
        throw new AppException(
          ErrorCode.VALIDATION_ERROR,
          'Request structure is too deeply nested.',
          HttpStatus.BAD_REQUEST,
        );
      }
    }

    next();
  }
}
