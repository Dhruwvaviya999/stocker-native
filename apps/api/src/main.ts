import { Logger, type LogLevel as NestLogLevel, RequestMethod } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { json, urlencoded } from 'express';
// Imported before ./app.module on purpose: @nestjs/core pulls in reflect-metadata,
// which the decorators in the module graph need at evaluation time.
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { ALLOW_ALL_ORIGINS, type AppConfig, LogLevel } from './config';

/**
 * Maximum accepted request body.
 *
 * 256 KB, and the number is derived rather than picked. The largest legitimate
 * request this API accepts is a purchase order or a sale at its DTO-enforced
 * ceiling of items; each line is a handful of ids and integers, well under
 * 200 bytes, so the biggest real body is a few tens of kilobytes. There are no
 * file uploads and no image payloads — product images are URLs.
 *
 * Express defaults to 100 KB, which happens to be in the right region, but a
 * default is not a decision: it can change with a dependency bump, and nothing
 * documents why it is what it is. Stating it makes the ceiling reviewable and
 * lets the security suite assert on it.
 *
 * Deliberately not generous. Every megabyte a caller can send is a megabyte
 * this process buffers before any guard has run.
 */
const MAX_REQUEST_BODY = '256kb';

/**
 * Maximum accepted URL length, in bytes.
 *
 * Node's HTTP parser caps headers (and therefore the request line) at 16 KB by
 * default, so this is a second, tighter bound on the one input that is not a
 * body: a query string. Every query parameter in this API is a search term, an
 * id, a date or a page number, all capped by their DTOs — 4 KB is far more than
 * any of them need and far less than a URL crafted to make the router work.
 */
const MAX_URL_LENGTH = 4_096;

/** Ordered least → most severe; a configured level enables itself and everything above. */
const LOG_LEVEL_SEVERITY: readonly LogLevel[] = [
  LogLevel.Verbose,
  LogLevel.Debug,
  LogLevel.Log,
  LogLevel.Warn,
  LogLevel.Error,
  LogLevel.Fatal,
];

/** Exhaustive by construction — a new enum member becomes a compile error here. */
const NEST_LOG_LEVEL: Record<LogLevel, NestLogLevel> = {
  [LogLevel.Verbose]: 'verbose',
  [LogLevel.Debug]: 'debug',
  [LogLevel.Log]: 'log',
  [LogLevel.Warn]: 'warn',
  [LogLevel.Error]: 'error',
  [LogLevel.Fatal]: 'fatal',
};

function resolveLogLevels(level: LogLevel): NestLogLevel[] {
  const index = LOG_LEVEL_SEVERITY.indexOf(level);
  const enabled = index === -1 ? LOG_LEVEL_SEVERITY : LOG_LEVEL_SEVERITY.slice(index);
  return enabled.map((value) => NEST_LOG_LEVEL[value]);
}

async function bootstrap(): Promise<void> {
  // `abortOnError: false` makes NestFactory reject instead of calling
  // process.exit(1) itself — without it the catch block below never runs and a
  // bootstrap failure (a bad MONGODB_URI, a DI error) prints Nest's own output
  // and dies before our handler can log the reason.
  const app = await NestFactory.create(AppModule, { bufferLogs: true, abortOnError: false });
  const configService = app.get(ConfigService);

  const nodeEnv = configService.getOrThrow<AppConfig['nodeEnv']>('nodeEnv');
  const port = configService.getOrThrow<AppConfig['port']>('port');
  const apiPrefix = configService.getOrThrow<AppConfig['apiPrefix']>('apiPrefix');
  const corsOrigins = configService.getOrThrow<AppConfig['corsOrigins']>('corsOrigins');
  const logLevel = configService.getOrThrow<AppConfig['logLevel']>('logLevel');

  // Also flushes the buffered startup logs.
  app.useLogger(resolveLogLevels(logLevel));

  // Everything lives under the prefix except the probe, which stays at /health
  // by convention so orchestrators need no version-aware configuration.
  app.setGlobalPrefix(apiPrefix, {
    exclude: [{ path: 'health', method: RequestMethod.GET }],
  });

  const allowAllOrigins = corsOrigins.includes(ALLOW_ALL_ORIGINS);

  /*
   * PRODUCTION REFUSES TO START WITH A WILDCARD ORIGIN.
   *
   * Previously this was a warning, which is the failure mode the phase brief
   * calls out by name: a development default that silently becomes the
   * production configuration. A wildcard is genuinely correct in development —
   * the Expo client is not a browser and sends no Origin at all — and genuinely
   * dangerous in production, where it would combine with an authenticated API
   * reachable from any website a signed-in user happens to visit.
   *
   * `credentials` is already switched off for a wildcard below, which is what
   * stops a browser sending cookies. This is the second layer: refusing to run
   * at all is the only version of this rule that cannot be missed in a log.
   */
  if (allowAllOrigins && nodeEnv === 'production') {
    throw new Error(
      'CORS_ORIGINS is "*" and NODE_ENV is "production".\n' +
        'Set an explicit comma-separated allow-list, e.g.\n' +
        '  CORS_ORIGINS=https://app.example.com,https://admin.example.com',
    );
  }

  /*
   * Body and URL limits, applied BEFORE the router.
   *
   * The point of the placement is that an oversized body is refused while it is
   * still arriving — no guard runs, no database is touched, and the process
   * never buffers more than the limit. body-parser answers 413, which the
   * global filter turns into the standard envelope because it carries an
   * http-errors status.
   */
  app.use(json({ limit: MAX_REQUEST_BODY }));
  app.use(urlencoded({ extended: false, limit: MAX_REQUEST_BODY }));
  app.use((request: { url?: string }, response: { status: (code: number) => { end: () => void } }, next: () => void) => {
    if ((request.url?.length ?? 0) > MAX_URL_LENGTH) {
      response.status(414).end();
      return;
    }
    next();
  });

  app.enableCors({
    // `true` reflects the caller's Origin header; a literal "*" is rejected by
    // browsers whenever credentials are enabled.
    origin: allowAllOrigins ? true : corsOrigins,
    // Reflecting any origin *and* allowing credentials would let any website a
    // signed-in user visits call this API with their cookies. Credentials are
    // therefore only enabled once an explicit allow-list is configured — which
    // is what production must do anyway.
    credentials: !allowAllOrigins,
  });

  // Lets Mongoose close its pool on SIGTERM instead of dropping connections.
  app.enableShutdownHooks();

  // 0.0.0.0 is required: the default localhost binding is unreachable from an
  // Android emulator or a physical device on the LAN.
  await app.listen(port, '0.0.0.0');

  const logger = new Logger('Bootstrap');
  logger.log(`Stocker API listening on ${await app.getUrl()}`);
  logger.log(`Environment: ${nodeEnv} | routes: /${apiPrefix} | health probe: /health`);
  logger.log(`CORS origins: ${allowAllOrigins ? 'all (reflected)' : corsOrigins.join(', ')}`);
}

bootstrap().catch((error: unknown) => {
  const logger = new Logger('Bootstrap');
  logger.error(
    'Failed to start the application',
    error instanceof Error ? error.stack : String(error),
  );
  // bufferLogs holds messages until a logger is attached; if we failed before
  // that, this is the only way the reason reaches the console.
  Logger.flush();
  process.exit(1);
});
