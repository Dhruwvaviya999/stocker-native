import { Injectable, type NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';

import { attachRequestId, runWithRequestId } from '../request-id';

/**
 * The first thing that touches a request.
 *
 * Middleware rather than an interceptor on purpose: an interceptor runs inside
 * the Nest pipeline, which means a request rejected by body-parser — an
 * oversized payload, malformed JSON — would never get an id, and those are
 * exactly the failures somebody needs to correlate.
 */
@Injectable()
export class RequestContextMiddleware implements NestMiddleware {
  use(request: Request, response: Response, next: NextFunction): void {
    const requestId = attachRequestId(request, response);
    // `next()` is called INSIDE the storage scope, so everything the request
    // goes on to await — guards, the handler, a service, an after-commit hook —
    // can read the id without being handed it. See `runWithRequestId`.
    runWithRequestId(requestId, () => {
      next();
    });
  }
}
