import { Module } from '@nestjs/common';

import { HealthController } from './health.controller';
import { HealthService } from './health.service';

/**
 * No `imports` are needed: ConfigModule is registered globally in AppModule and
 * MongooseModule's core module is `@Global()`, so both ConfigService and the
 * Mongoose connection token resolve here without re-importing either.
 */
@Module({
  controllers: [HealthController],
  providers: [HealthService],
  exports: [HealthService],
})
export class HealthModule {}
