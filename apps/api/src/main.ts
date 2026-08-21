import { Logger, type LogLevel as NestLogLevel, RequestMethod } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
// Imported before ./app.module on purpose: @nestjs/core pulls in reflect-metadata,
// which the decorators in the module graph need at evaluation time.
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { ALLOW_ALL_ORIGINS, type AppConfig, LogLevel } from './config';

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

  if (allowAllOrigins && nodeEnv === 'production') {
    new Logger('Bootstrap').warn(
      'CORS_ORIGINS is "*" in production. Set an explicit comma-separated allow-list.',
    );
  }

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
