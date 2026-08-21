import { Logger, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { MongooseModule, type MongooseModuleFactoryOptions } from '@nestjs/mongoose';
import type { Connection } from 'mongoose';
import type { AppConfig } from '../config';

/** Fail fast instead of hanging for the driver's 30s default. */
const SERVER_SELECTION_TIMEOUT_MS = 5000;
const MAX_POOL_SIZE = 10;

/**
 * @nestjs/mongoose retries the initial connection on top of the driver's own
 * timeout, and its defaults (9 attempts, 3s apart) would stretch an
 * unreachable MONGODB_URI into roughly a minute of silence before the process
 * gives up — which reads as a hang, not a misconfiguration.
 */
const RETRY_ATTEMPTS = 2;
const RETRY_DELAY_MS = 2000;

@Module({
  imports: [
    MongooseModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (configService: ConfigService): MongooseModuleFactoryOptions => {
        const logger = new Logger('Database');
        const database = configService.getOrThrow<AppConfig['database']>('database');
        const isProduction = configService.getOrThrow<AppConfig['isProduction']>('isProduction');

        return {
          uri: database.uri,
          // Only send dbName when set, otherwise Mongoose uses the URI's database.
          ...(database.name ? { dbName: database.name } : {}),
          serverSelectionTimeoutMS: SERVER_SELECTION_TIMEOUT_MS,
          retryAttempts: RETRY_ATTEMPTS,
          retryDelay: RETRY_DELAY_MS,
          maxPoolSize: MAX_POOL_SIZE,
          retryWrites: true,
          // Index building on every boot is a startup tax in production.
          autoIndex: !isProduction,
          onConnectionCreate: (connection: Connection): void => {
            // SECURITY: never log the URI — it can carry credentials.
            connection.on('connected', () => logger.log('MongoDB connection established'));
            connection.on('disconnected', () => logger.warn('MongoDB connection lost'));
            connection.on('error', (error: Error) =>
              logger.error(`MongoDB connection error: ${error.message}`),
            );
          },
        };
      },
    }),
  ],
  exports: [MongooseModule],
})
export class DatabaseModule {}
