import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import { User, UserSchema } from './schemas/user.schema';
import { UsersService } from './users.service';

/**
 * Owns the user collection.
 *
 * `MongooseModule` is re-exported alongside `UsersService` so an importing
 * module (AuthModule) can also `@InjectModel(User.name)` directly when it needs
 * the model rather than the service — re-exporting the dynamic module is what
 * makes the `UserModel` provider token visible downstream.
 */
@Module({
  imports: [MongooseModule.forFeature([{ name: User.name, schema: UserSchema }])],
  providers: [UsersService],
  exports: [UsersService, MongooseModule],
})
export class UsersModule {}
