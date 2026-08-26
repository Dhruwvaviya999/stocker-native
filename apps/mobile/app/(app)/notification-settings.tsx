import { useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { Linking, View } from 'react-native';

import { ErrorState, LoadingState } from '@/components/feedback';
import { Header, Screen } from '@/components/layout';
import { Button, Card, Divider, Text, ToggleRow } from '@/components/ui';
import {
  ensurePushRegistration,
  useNotificationPreferences,
  useUpdateNotificationPreferences,
  type PushUnavailableReason,
} from '@/features/notifications';
import { getUserMessage, normalizeError } from '@/lib/api';

/**
 * What each reason means for the person reading it.
 *
 * Written as facts and next steps rather than errors, because none of these is
 * a fault: declining a permission is a choice, a simulator has no push
 * transport, and the web has none either. Every one of them leaves the app
 * fully usable — the notification centre is the mechanism, push is the
 * convenience.
 */
const REASON_MESSAGE: Readonly<Record<PushUnavailableReason, string>> = {
  'permission-denied':
    'This device has not given Stocker permission to show notifications. Alerts still appear in the notification centre.',
  'unsupported-platform':
    'Push notifications are not available on the web. Alerts appear in the notification centre.',
  'no-project-id':
    'This build cannot receive push notifications. Alerts still appear in the notification centre.',
  unavailable:
    'This device could not be registered for push notifications right now. Alerts still appear in the notification centre.',
};

/**
 * Push preferences, and this device's registration state.
 *
 * ============ TWO DIFFERENT THINGS ON ONE SCREEN ============
 * The switches are a SERVER preference belonging to the person: turn one off
 * and no device of theirs buzzes for that kind of alert. The registration
 * notice below them is about THIS DEVICE: whether the OS has granted permission
 * and whether an address was obtained.
 *
 * They are shown together because a person does not distinguish them — "why am
 * I not getting alerts?" has an answer in either half — and kept visually
 * separate because turning a switch on cannot grant an OS permission, and no
 * amount of UI should imply that it can.
 * ===========================================================
 *
 * ============ WHAT A PREFERENCE DOES NOT DO ============
 * It never suppresses the RECORD. Every alert a person is entitled to still
 * lands in their notification centre and still counts towards the badge; the
 * preference governs delivery only. An operational alert somebody can silently
 * never receive is worse than one they can mute.
 * =======================================================
 */
export default function NotificationSettingsScreen() {
  const router = useRouter();
  const preferences = useNotificationPreferences();
  const update = useUpdateNotificationPreferences();

  const [pushState, setPushState] = useState<
    { status: 'checking' } | { status: 'registered' } | { status: 'unavailable'; reason: PushUnavailableReason }
  >({ status: 'checking' });

  useEffect(() => {
    let cancelled = false;

    void ensurePushRegistration().then((result) => {
      if (cancelled) return;
      setPushState(
        result.registered
          ? { status: 'registered' }
          : { status: 'unavailable', reason: result.reason ?? 'unavailable' },
      );
    });

    return () => {
      cancelled = true;
    };
  }, []);

  if (preferences.isPending) {
    return (
      <Screen>
        <Header title="Notifications" onBack={() => router.back()} />
        <LoadingState label="Loading preferences" />
      </Screen>
    );
  }

  if (preferences.isError) {
    return (
      <Screen>
        <Header title="Notifications" onBack={() => router.back()} />
        <ErrorState
          description={getUserMessage(normalizeError(preferences.error))}
          onRetry={() => { void preferences.refetch(); }}
        />
      </Screen>
    );
  }

  const current = preferences.data;
  const pushOff = !current.pushEnabled;

  return (
    <Screen scroll>
      <Header title="Notifications" onBack={() => router.back()} />

      <View className="gap-4 py-4">
        <Card padding="md" className="gap-1">
          <ToggleRow
            label="Push notifications"
            description="Off means alerts appear only in the notification centre."
            value={current.pushEnabled}
            disabled={update.isPending}
            onValueChange={(pushEnabled) => { update.mutate({ pushEnabled }); }}
          />

          <Divider />

          <ToggleRow
            label="Low stock"
            description="When an item falls to its reorder point."
            value={current.lowStockPushEnabled}
            // Disabled rather than hidden when push is off entirely: hiding
            // them would lose the settings a person had chosen, and make the
            // master switch look like it deleted something.
            disabled={update.isPending || pushOff}
            onValueChange={(lowStockPushEnabled) => { update.mutate({ lowStockPushEnabled }); }}
          />
          <ToggleRow
            label="Out of stock"
            description="When an item runs out completely."
            value={current.outOfStockPushEnabled}
            disabled={update.isPending || pushOff}
            onValueChange={(outOfStockPushEnabled) => { update.mutate({ outOfStockPushEnabled }); }}
          />
        </Card>

        {update.errorMessage === null ? null : (
          <Text variant="caption" tone="destructive" className="px-gutter">
            {update.errorMessage}
          </Text>
        )}

        <Card padding="md" className="gap-2">
          <Text variant="label" weight="semibold" tone="muted">
            THIS DEVICE
          </Text>

          {pushState.status === 'checking' ? (
            <Text variant="bodySm" tone="muted">
              Checking…
            </Text>
          ) : pushState.status === 'registered' ? (
            <Text variant="bodySm" tone="muted">
              This device is registered to receive alerts.
            </Text>
          ) : (
            <>
              <Text variant="bodySm" tone="muted">
                {REASON_MESSAGE[pushState.reason]}
              </Text>
              {pushState.reason === 'permission-denied' ? (
                // Only for the one reason a person can actually act on. Sending
                // somebody to Settings to fix a missing project id would waste
                // their time.
                <Button
                  label="Open device settings"
                  variant="secondary"
                  onPress={() => { void Linking.openSettings(); }}
                />
              ) : null}
            </>
          )}
        </Card>

        <Text variant="caption" tone="subtle" className="px-gutter">
          Alerts go to admins and managers. They are raised when an item crosses a
          threshold, not repeatedly while it stays there.
        </Text>
      </View>
    </Screen>
  );
}
