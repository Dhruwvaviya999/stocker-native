import { Injectable } from '@nestjs/common';

import {
  PushDeliveryProvider,
  type PushDeliveryResult,
  type PushMessage,
} from './push-delivery';

/**
 * Records what would have been sent, and sends nothing.
 *
 * Bound in place of `ExpoPushProvider` by every test, which is what lets the
 * whole delivery path — recipient resolution, preference filtering, token
 * lookup, invalid-token cleanup — be asserted without a network call, an Expo
 * account or a physical device.
 *
 * `invalidate` exists so the cleanup path is testable too: a test can declare
 * an address dead and assert that the row is deactivated and never used again.
 */
@Injectable()
export class FakePushProvider extends PushDeliveryProvider {
  readonly sentMessages: PushMessage[] = [];

  /** Addresses this fake will report as no longer registered. */
  private readonly invalid = new Set<string>();

  /** Makes the next send fail wholesale, as an unreachable provider would. */
  failNextSend = false;

  send(messages: readonly PushMessage[]): Promise<PushDeliveryResult> {
    if (this.failNextSend) {
      this.failNextSend = false;
      // Mirrors the real provider's contract: a failure is reported, never
      // thrown. Nothing above this may be allowed to break because a push did
      // not go out.
      return Promise.resolve({ sent: 0, failed: messages.length, invalidTokens: [] });
    }

    const invalidTokens = messages
      .map((message) => message.token)
      .filter((token) => this.invalid.has(token));

    for (const message of messages) {
      if (!this.invalid.has(message.token)) this.sentMessages.push(message);
    }

    return Promise.resolve({
      sent: messages.length - invalidTokens.length,
      failed: invalidTokens.length,
      invalidTokens,
    });
  }

  invalidate(token: string): void {
    this.invalid.add(token);
  }

  reset(): void {
    this.sentMessages.length = 0;
    this.invalid.clear();
    this.failNextSend = false;
  }
}
