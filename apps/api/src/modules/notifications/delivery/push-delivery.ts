import type { NotificationType } from '../enums/notification-type.enum';

/**
 * One push, addressed and ready to send.
 *
 * Deliberately transport-agnostic: no Expo types, no `sound`, no `channelId`.
 * Anything a specific provider needs it derives for itself, which is what makes
 * a second channel — email, SMS, a webhook — a new implementation rather than a
 * rewrite of the notification logic.
 */
export interface PushMessage {
  /** Opaque address. Never logged; see `describeToken`. */
  readonly token: string;
  readonly title: string;
  readonly body: string;
  readonly type: NotificationType;
  /**
   * What the client should open. Ids only — never a route.
   *
   * A stored path would let a notification written today dictate navigation in
   * a client three versions from now, and a tapped notification would bypass
   * the screen's own authorisation. The client resolves the id through the API,
   * which enforces the tenant boundary as it does for any other read.
   */
  readonly reference?: { readonly type: string; readonly id: string };
}

/**
 * What happened to each address.
 *
 * `invalidTokens` is the only part the caller acts on: those rows are
 * deactivated so nothing keeps sending to a device that has uninstalled the
 * app. Everything else is diagnostics.
 */
export interface PushDeliveryResult {
  readonly sent: number;
  readonly failed: number;
  /** Addresses the provider says no longer exist. Deactivated by the caller. */
  readonly invalidTokens: readonly string[];
}

/**
 * The seam between notification LOGIC and notification TRANSPORT.
 *
 * The notification service knows who should be told and what to say. It does
 * not know that Expo exists. That separation is what section 91 asks for, and
 * it is also what makes the tests honest — the suite binds `FakePushProvider`
 * and asserts on what would have been sent, without a network call and without
 * a real device.
 *
 * An implementation MUST NOT THROW. Delivery is best-effort by design: a push
 * that cannot be sent leaves the in-app notification exactly where it was, and
 * the user still sees it in the notification centre.
 */
export abstract class PushDeliveryProvider {
  abstract send(messages: readonly PushMessage[]): Promise<PushDeliveryResult>;
}

/** DI token. A class token would drag the Expo implementation into every importer. */
export const PUSH_DELIVERY_PROVIDER = Symbol('PUSH_DELIVERY_PROVIDER');

export const EMPTY_DELIVERY_RESULT: PushDeliveryResult = {
  sent: 0,
  failed: 0,
  invalidTokens: [],
};
