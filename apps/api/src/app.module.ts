import { Module, ValidationPipe } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_FILTER, APP_INTERCEPTOR, APP_PIPE } from '@nestjs/core';
import { AllExceptionsFilter, ResponseInterceptor, validationPipeOptions } from './common';
import { configuration, validateEnv } from './config';
import { DatabaseModule } from './database/database.module';
import { AuthModule } from './modules/auth/auth.module';
import { AuthzModule } from './modules/authz/authz.module';
import { CompaniesModule } from './modules/companies/companies.module';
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
    CompaniesModule,
    // GUARD ORDER. Nest runs global guards in the order their APP_GUARD
    // providers are registered, which follows this import order:
    //
    //   AuthModule  -> JwtAuthGuard        who is calling
    //   AuthzModule -> CompanyContextGuard which company, and what may they do
    //               -> PermissionsGuard    is that enough for this route
    //
    // Swapping these two imports breaks the chain silently: the company guard
    // would run before anyone is authenticated and find no user.
    AuthModule,
    AuthzModule,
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
