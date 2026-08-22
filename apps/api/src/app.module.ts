import { Module, ValidationPipe } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_FILTER, APP_INTERCEPTOR, APP_PIPE } from '@nestjs/core';
import { AllExceptionsFilter, ResponseInterceptor, validationPipeOptions } from './common';
import { configuration, validateEnv } from './config';
import { DatabaseModule } from './database/database.module';
import { AuthModule } from './modules/auth/auth.module';
import { HealthModule } from './modules/health/health.module';
import { UsersModule } from './modules/users/users.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      cache: true,
      validate: validateEnv,
      load: [configuration],
      // .env.local wins over .env so a developer's overrides stay untracked.
      envFilePath: ['.env.local', '.env'],
    }),
    DatabaseModule,
    HealthModule,
    UsersModule,
    // Registers the JwtAuthGuard as a global APP_GUARD, so every route is
    // protected unless it opts out with @Public().
    AuthModule,
  ],
  providers: [
    // Registered as DI providers rather than app.useGlobal*() so they can
    // inject services and be overridden in tests.
    {
      provide: APP_PIPE,
      useFactory: (): ValidationPipe => new ValidationPipe(validationPipeOptions),
    },
    { provide: APP_INTERCEPTOR, useClass: ResponseInterceptor },
    { provide: APP_FILTER, useClass: AllExceptionsFilter },
  ],
})
export class AppModule {}
