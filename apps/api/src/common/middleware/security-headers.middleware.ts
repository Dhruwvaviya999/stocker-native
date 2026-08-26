import { Injectable, type NestMiddleware } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { NextFunction, Request, Response } from 'express';

import type { AppConfig } from '@/config';

/**
 * The HTTP security headers this API actually needs, and only those.
 *
 * Helmet was the obvious alternative and was deliberately not used. Helmet's
 * value is its defaults for an application that serves HTML — a Content
 * Security Policy, `X-XSS-Protection`, `X-DNS-Prefetch-Control`, an origin
 * agent cluster hint. This API serves `application/json` to a React Native
 * client and nothing else: there is no document to protect, no script to
 * constrain and no DOM to poison, so most of that surface is inert. Enabling a
 * CSP on a JSON response is cargo cult, not defence.
 *
 * What remains genuinely useful is short enough to write out and reason about,
 * which is the whole argument for writing it out.
 */
@Injectable()
export class SecurityHeadersMiddleware implements NestMiddleware {
  private readonly isProduction: boolean;

  constructor(configService: ConfigService) {
    this.isProduction = configService.getOrThrow<AppConfig['isProduction']>('isProduction');
  }

  use(_request: Request, response: Response, next: NextFunction): void {
    /*
     * Stops a browser second-guessing our Content-Type.
     *
     * The one header on this list that defends against a real, concrete attack
     * on a JSON API: without it a response whose body happens to start with
     * markup can be sniffed as HTML and executed in the origin's context.
     */
    response.setHeader('X-Content-Type-Options', 'nosniff');

    /*
     * Nothing here is ever a frame. The API returns JSON, and the only HTML it
     * could produce is an unexpected error page — which is exactly the thing
     * worth refusing to frame.
     */
    response.setHeader('X-Frame-Options', 'DENY');

    /*
     * Request paths in this API carry document ids. A referrer header would
     * hand those to any third-party host a browser navigated on to.
     */
    response.setHeader('Referrer-Policy', 'no-referrer');

    /*
     * Refuses to let a page on another origin embed a response as a subresource.
     * CORS governs what script can READ; this governs what the browser will
     * load at all.
     */
    response.setHeader('Cross-Origin-Resource-Policy', 'same-origin');

    /*
     * PRODUCTION ONLY, and that restriction matters.
     *
     * HSTS tells a browser never to speak plain HTTP to this host again, for
     * the stated duration. Sent from a development server on `http://localhost`
     * it would poison the developer's browser against every other local service
     * on that host — a self-inflicted outage that survives restarts and is
     * awkward to undo.
     *
     * One year, with subdomains, and no `preload`: preloading is a submission
     * to a browser-vendor list that is very hard to reverse, and that is a
     * deployment decision rather than a code one.
     */
    if (this.isProduction) {
      response.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }

    /*
     * Express announces itself by default. Naming the framework and its version
     * range tells somebody which published advisories to try first, and tells a
     * legitimate client nothing at all.
     */
    response.removeHeader('X-Powered-By');

    next();
  }
}
