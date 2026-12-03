import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import { CompaniesModule } from '@/modules/companies/companies.module';
import { UsersModule } from '@/modules/users/users.module';

import { ExpoPushProvider } from './delivery/expo-push.provider';
import { PUSH_DELIVERY_PROVIDER } from './delivery/push-delivery';
import { NotificationRecipientsService } from './notification-recipients.service';
import { NotificationsController } from './notifications.controller';
import { NotificationsService } from './notifications.service';
import {
  NotificationPreference,
  NotificationPreferenceSchema,
} from './schemas/notification-preference.schema';
import { Notification, NotificationSchema } from './schemas/notification.schema';
import { PushToken, PushTokenSchema } from './schemas/push-token.schema';
import { StockAlertService } from './stock-alert.service';

/**
 * Notifications, and the stock alerts that are currently their only source.
 *
 * DEPENDS ON companies and users, to work out who should be told. Depends on
 * NOTHING in inventory, and that direction is deliberate: `StockAlertService`
 * takes a plain `StockTransition` interface, so the inventory module can hand
 * one over without either module importing the other's documents. Inventory
 * imports this module, exactly as purchasing and sales import inventory.
 *
 * The delivery provider is bound through a symbol token so nothing above the
 * abstraction knows Expo exists — see `delivery/push-delivery.ts`. Tests
 * override the same token with `FakePushProvider`.
 */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Notification.name, schema: NotificationSchema },
      { name: NotificationPreference.name, schema: NotificationPreferenceSchema },
      { name: PushToken.name, schema: PushTokenSchema },
    ]),
    // Brings the CompanyMembership model, so recipients can be resolved without
    // this module redeclaring the schema.
    CompaniesModule,
    UsersModule,
  ],
  controllers: [NotificationsController],
  providers: [
    NotificationsService,
    NotificationRecipientsService,
    StockAlertService,
    { provide: PUSH_DELIVERY_PROVIDER, useClass: ExpoPushProvider },
  ],
  exports: [NotificationsService, StockAlertService],
})
export class NotificationsModule {}
