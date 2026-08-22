import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { JwtModule } from '@nestjs/jwt';
import { MongooseModule } from '@nestjs/mongoose';
import { PassportModule } from '@nestjs/passport';

import { CompaniesModule } from '@/modules/companies/companies.module';
import { UsersModule } from '@/modules/users/users.module';

import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { JwtAuthGuard } from './guards/jwt-auth.guard';
import { PasswordService } from './password.service';
import { RefreshToken, RefreshTokenSchema } from './schemas/refresh-token.schema';
import { JwtStrategy } from './strategies/jwt.strategy';
import { TokenService } from './token.service';

@Module({
  imports: [
    UsersModule,
    // `/auth/me` reports which companies the caller may enter. The dependency
    // runs one way only — CompaniesModule knows nothing about auth — so there
    // is no cycle.
    CompaniesModule,
    PassportModule,
    // Deliberately empty: TokenService passes the access or refresh secret with
    // every sign and verify call. A secret configured here would become the
    // silent default, and one forgotten option would let a refresh token verify
    // as an access token.
    JwtModule.register({}),
    MongooseModule.forFeature([{ name: RefreshToken.name, schema: RefreshTokenSchema }]),
  ],
  controllers: [AuthController],
  providers: [
    AuthService,
    TokenService,
    PasswordService,
    JwtStrategy,
    // Global: every route in the application is authenticated unless it is
    // marked `@Public()`. Nest hoists APP_GUARD providers out of this module,
    // so importing AuthModule once in AppModule protects the whole app.
    { provide: APP_GUARD, useClass: JwtAuthGuard },
  ],
  exports: [AuthService, TokenService],
})
export class AuthModule {}
