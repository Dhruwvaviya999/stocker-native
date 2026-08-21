import { router, Stack } from 'expo-router';
import { View } from 'react-native';

import { EmptyState } from '@/components/feedback';
import { Screen } from '@/components/layout';

export default function NotFoundScreen() {
  return (
    <>
      <Stack.Screen options={{ title: 'Not found' }} />
      <Screen padded>
        <View className="flex-1 justify-center">
          <EmptyState
            icon="compass-outline"
            title="Screen not found"
            description="That link does not point anywhere in this build."
            actionLabel="Back to Overview"
            // `replace` rather than `push`: a dead route should not stay in history.
            onAction={() => router.replace('/')}
          />
        </View>
      </Screen>
    </>
  );
}
