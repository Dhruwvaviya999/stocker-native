/**
 * Registering this device for push, and reacting when somebody taps an alert.
 *
 * ============ WHY THIS IS A HOOK AND NOT A MODULE SIDE EFFECT ============
 * Both halves need a signed-in session. Registration posts to an authenticated
 * endpoint, and the tap handler navigates into the signed-in half of the app.
 * Running either at import time would fire before there was a session to attach
 * them to.
 *
 * ============ EVERYTHING HERE IS OPTIONAL ============
 * Push is a convenience on top of the notification centre, never the mechanism.
 * If registration fails, if the module is missing, if permission was declined —
 * the app is unaffected and alerts still arrive in the list. Nothing in this
 * file may throw, and nothing above it branches on whether it worked.
 */

import { useRouter } from 'expo-router';
import { useEffect } from 'react';

import { createLogger } from '@/lib/logger';
import { useActiveCompanyId } from '@/store/company-store';

import { ensurePushRegistration } from './push';

const log = createLogger('push');

/**
 * Pulls a stock-position id out of a notification's data payload.
 *
 * ============ WHY IT VALIDATES INSTEAD OF TRUSTING ============
 * This payload arrives from outside the app. It came through Expo's service
 * from our own server, which is where it SHOULD have come from — but a push
 * payload is still the least trustworthy input this app handles, and it is used
 * to navigate.
 *
 * So an id is accepted only if it is a plain 24-character hex string, the shape
 * of a MongoDB object id. That is not a security boundary on its own — the
 * server authorises the request that follows — it is what stops a malformed or
 * hostile payload from being interpolated into a route.
 *
 * The reference TYPE is checked too. A payload naming something this app has no
 * screen for opens nothing at all rather than guessing.
 */
export function inventoryIdFromPushData(data: unknown): string | null {
  if (typeof data !== 'object' || data === null) return null;

  const record = data as Record<string, unknown>;
  if (record['referenceType'] !== 'INVENTORY') return null;

  const id = record['referenceId'];
  if (typeof id !== 'string') return null;
  if (!/^[0-9a-f]{24}$/i.test(id)) return null;

  return id;
}

/**
 * Registers this device once a company is active.
 *
 * Waits for the company rather than only the session, because the request
 * carries `X-Company-Id` like every other — firing it during the gap between
 * sign-in and company selection would spend one of a small rate-limit budget on
 * a request that cannot succeed.
 *
 * Runs once per company: `ensurePushRegistration` returns immediately if this
 * session already holds an address, so a company switch does not re-register.
 * The address belongs to the device and the person, not to the company.
 */
export function usePushRegistration(): void {
  const companyId = useActiveCompanyId();

  useEffect(() => {
    if (companyId === null) return;

    let cancelled = false;
    void ensurePushRegistration().then((result) => {
      if (cancelled || result.registered) return;
      // Debug, not warn: every reason is a normal state — a simulator, the web,
      // a declined permission. See `PushUnavailableReason`.
      log.debug('push not registered', { reason: result.reason });
    });

    return () => {
      cancelled = true;
    };
  }, [companyId]);
}

/**
 * Opens the stock position behind a tapped notification.
 *
 * ============ WHAT IT DOES NOT DO ============
 * It does not render the numbers from the payload. A push notification is a
 * record of something that WAS true; by the time somebody taps it the shelf may
 * have been restocked. Navigating to the position means the screen that opens
 * shows what is true now, fetched fresh, rather than a figure carried in a
 * message.
 *
 * It also handles only the COLD-START case's live counterpart — a tap while the
 * app is running. A tap that launches the app from scratch is handled by the
 * same listener once the tree has mounted, because Expo replays the last
 * response to a listener registered during startup.
 * =============================================
 */
export function useNotificationTapHandler(): void {
  const router = useRouter();

  useEffect(() => {
    let cancelled = false;
    let remove: (() => void) | null = null;

    void (async () => {
      let notifications: typeof import('expo-notifications');
      try {
        // Lazy, for the same reasons as in `./push.ts`: no native module in the
        // web bundle or the test environment, and a build without it still runs.
        notifications = await import('expo-notifications');
      } catch {
        return;
      }
      if (cancelled) return;

      const subscription = notifications.addNotificationResponseReceivedListener((response) => {
        const id = inventoryIdFromPushData(response.notification.request.content.data);
        if (id === null) return;
        router.push(`/inventory/${id}`);
      });

      remove = () => { subscription.remove(); };
    })();

    return () => {
      cancelled = true;
      remove?.();
    };
  }, [router]);
}
