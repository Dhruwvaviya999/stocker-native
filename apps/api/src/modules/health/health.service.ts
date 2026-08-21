import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection, ConnectionStates } from 'mongoose';

import type { DatabaseHealth, HealthResponseDto } from './dto/health-response.dto';

/**
 * Mongoose readyState codes are 0 disconnected, 1 connected, 2 connecting,
 * 3 disconnecting, 99 uninitialized. Only `connected` is healthy: a socket that
 * is still connecting cannot serve a query, so it must not report `ok`.
 */
const CONNECTED_READY_STATE: ConnectionStates = ConnectionStates.connected;

const HEALTH_MESSAGE = 'Inventory API is running';

/**
 * Fallbacks used only when configuration does not supply the value. The version
 * is a constant rather than a `require('package.json')`, which would resolve
 * relative to `dist/` and break the compiled build.
 */
const FALLBACK_ENVIRONMENT = 'unknown';
const FALLBACK_API_VERSION = '0.1.0';

/** Config keys consulted in order for the API version; the first non-empty wins. */
const VERSION_CONFIG_KEYS: readonly string[] = ['apiVersion', 'version'];

@Injectable()
export class HealthService {
  constructor(
    @InjectConnection() private readonly connection: Connection,
    private readonly configService: ConfigService,
  ) {}

  getHealth(): HealthResponseDto {
    const database = this.getDatabaseHealth();

    return {
      status: database.status === 'connected' ? 'ok' : 'degraded',
      message: HEALTH_MESSAGE,
      uptime: Math.round(process.uptime()),
      environment: this.readConfigString('nodeEnv') ?? FALLBACK_ENVIRONMENT,
      version: this.resolveVersion(),
      database,
    };
  }

  private getDatabaseHealth(): DatabaseHealth {
    const isConnected = this.connection.readyState === CONNECTED_READY_STATE;
    const database: DatabaseHealth = {
      status: isConnected ? 'connected' : 'disconnected',
    };

    // `name` is only populated by Mongoose once the connection is open, so it is
    // reported alongside a live connection and omitted otherwise.
    if (isConnected) {
      database.name = this.connection.name;
    }

    return database;
  }

  private resolveVersion(): string {
    for (const key of VERSION_CONFIG_KEYS) {
      const value = this.readConfigString(key);
      if (value !== undefined) {
        return value;
      }
    }
    return FALLBACK_API_VERSION;
  }

  /** Reads a config value, treating a missing or non-string entry as absent. */
  private readConfigString(key: string): string | undefined {
    const value = this.configService.get<string>(key);
    return typeof value === 'string' && value.length > 0 ? value : undefined;
  }
}
