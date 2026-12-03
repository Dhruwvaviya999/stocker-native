import { Injectable, Logger } from '@nestjs/common';

import { describeToken } from '../schemas/push-token.schema';

import {
  EMPTY_DELIVERY_RESULT,
  PushDeliveryProvider,
  type PushDeliveryResult,
  type PushMessage,
} from './push-delivery';

/**
 * Sends through Expo's push service.
 *
 * ================= WHY THERE IS NO SDK DEPENDENCY =================
 * `expo-server-sdk` exists and would work. It is not used, and the reason is
 * proportion rather than principle: what this provider needs is one HTTPS POST
 * of a JSON array to a documented, stable endpoint, plus the handling of two
 * error codes in the reply. The SDK adds a dependency to the API — a package
 * that has never had a dependency on anything Expo — in exchange for chunking
 * and a receipts API this application does not use.
 *
 * The endpoint accepts up to 100 messages per request; the batching below is
 * the whole of what the SDK's chunker does for this use case.
 *
 * If receipts, delivery statistics or FCM/APNs credentials management become
 * requirements, add the SDK then. It goes behind this same class, and nothing
 * above `PushDeliveryProvider` changes.
 * ==================================================================
 */
const EXPO_PUSH_ENDPOINT = 'https://exp.host/--/api/v2/push/send';

/** Expo's documented per-request maximum. */
const MAX_BATCH = 100;

/**
 * Short, because a push that has not gone out in ten seconds is not going out.
 *
 * This runs after a stock movement has already committed, so a slow provider
 * must never hold a request open — but the send is awaited rather than
 * abandoned so the invalid-token cleanup below actually happens.
 */
const REQUEST_TIMEOUT_MS = 10_000;

/** The one reply code that means "stop sending to this address". */
const DEVICE_NOT_REGISTERED = 'DeviceNotRegistered';

interface ExpoTicket {
  status?: string;
  details?: { error?: string };
}

interface ExpoResponse {
  data?: ExpoTicket[];
}

@Injectable()
export class ExpoPushProvider extends PushDeliveryProvider {
  private readonly logger = new Logger('ExpoPush');

  async send(messages: readonly PushMessage[]): Promise<PushDeliveryResult> {
    if (messages.length === 0) return EMPTY_DELIVERY_RESULT;

    let sent = 0;
    let failed = 0;
    const invalidTokens: string[] = [];

    for (let index = 0; index < messages.length; index += MAX_BATCH) {
      const batch = messages.slice(index, index + MAX_BATCH);
      const result = await this.sendBatch(batch);
      sent += result.sent;
      failed += result.failed;
      invalidTokens.push(...result.invalidTokens);
    }

    return { sent, failed, invalidTokens };
  }

  /**
   * NEVER THROWS. Delivery is best-effort by contract — the in-app notification
   * has already been written and is what the user actually sees.
   */
  private async sendBatch(batch: readonly PushMessage[]): Promise<PushDeliveryResult> {
    const payload = batch.map((message) => ({
      to: message.token,
      title: message.title,
      body: message.body,
      // Ids only. See the note on `PushMessage.reference`.
      data: {
        type: message.type,
        ...(message.reference === undefined
          ? {}
          : { referenceType: message.reference.type, referenceId: message.reference.id }),
      },
      // A stock alert is worth a sound; it is not worth an interruption that
      // overrides a phone's own quiet hours.
      sound: 'default',
      priority: 'high',
    }));

    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort();
    }, REQUEST_TIMEOUT_MS);

    try {
      const response = await fetch(EXPO_PUSH_ENDPOINT, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });

      if (!response.ok) {
        // The STATUS and the count. Not the payload, which contains addresses.
        this.logger.warn(
          `push rejected: HTTP ${String(response.status)} for ${String(batch.length)} message(s)`,
        );
        return { sent: 0, failed: batch.length, invalidTokens: [] };
      }

      return this.readTickets(batch, (await response.json()) as ExpoResponse);
    } catch (error: unknown) {
      this.logger.warn(
        `push failed for ${String(batch.length)} message(s): ${
          error instanceof Error ? error.message : 'unknown error'
        }`,
      );
      return { sent: 0, failed: batch.length, invalidTokens: [] };
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Matches Expo's tickets back to the addresses that produced them.
   *
   * The reply is positional — one ticket per message, in order — so a short or
   * reordered array would silently deactivate the wrong device. Anything the
   * indices do not line up with is counted as a failure rather than guessed at.
   */
  private readTickets(
    batch: readonly PushMessage[],
    body: ExpoResponse,
  ): PushDeliveryResult {
    const tickets = body.data ?? [];
    let sent = 0;
    let failed = 0;
    const invalidTokens: string[] = [];

    batch.forEach((message, index) => {
      const ticket = tickets[index];

      if (ticket?.status === 'ok') {
        sent += 1;
        return;
      }

      failed += 1;

      if (ticket?.details?.error === DEVICE_NOT_REGISTERED) {
        invalidTokens.push(message.token);
        // The DESCRIPTION, never the token. See `describeToken`.
        this.logger.debug(`token no longer registered: ${describeToken(message.token)}`);
      }
    });

    return { sent, failed, invalidTokens };
  }
}
