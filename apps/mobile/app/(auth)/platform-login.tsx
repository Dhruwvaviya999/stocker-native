import Ionicons from '@expo/vector-icons/Ionicons';
import { useRouter } from 'expo-router';
import { useForm } from 'react-hook-form';
import { View } from 'react-native';

import { FormField } from '@/components/form';
import { Header, Screen } from '@/components/layout';
import { Button, Text } from '@/components/ui';
import {
  platformLoginSchema,
  usePlatformLogin,
  type PlatformLoginValues,
} from '@/features/auth';
import { useThemeColors } from '@/lib/theme';
import { zodResolver } from '@/lib/validation';

const ERROR_ICON_SIZE = 18;

/** Same in-flow banner as the company sign-in screen. */
function FormError({ message }: { message: string }) {
  const colors = useThemeColors();

  return (
    <View
      accessible
      accessibilityRole="alert"
      accessibilityLiveRegion="polite"
      className="flex-row items-start gap-2 rounded-lg bg-destructive-subtle px-4 py-3"
    >
      <View className="pt-0.5">
        <Ionicons name="alert-circle-outline" size={ERROR_ICON_SIZE} color={colors.destructive} />
      </View>
      <Text variant="bodySm" tone="destructive" className="flex-1">
        {message}
      </Text>
    </View>
  );
}

/**
 * Platform administrator sign-in: username or email + password, no company.
 *
 * Only SUPER_ADMIN accounts get through — the server answers anyone else with
 * the same "incorrect username or password" as a wrong password, so this
 * screen cannot be used to find out which company users exist.
 */
export default function PlatformLoginScreen() {
  const router = useRouter();
  const login = usePlatformLogin();

  const { control, handleSubmit } = useForm<PlatformLoginValues>({
    resolver: zodResolver(platformLoginSchema),
    mode: 'onTouched',
    defaultValues: { identifier: '', password: '' },
  });

  // As on the company screen: a successful sign-in flips `(auth)/_layout` into
  // a redirect, so this screen never navigates on success itself.
  const submit = handleSubmit((values) => {
    login.mutate(values);
  });

  return (
    <Screen scroll padded keyboardAvoiding edges={['top', 'bottom']}>
      <Header title="Platform admin" onBack={() => router.back()} />

      <View className="flex-1 justify-center gap-8 py-10">
        <Text variant="body" tone="muted">
          For platform administrators who manage companies. Company staff sign in with their
          company code instead.
        </Text>

        <View className="gap-4">
          {login.errorMessage ? <FormError message={login.errorMessage} /> : null}

          <FormField
            control={control}
            name="identifier"
            label="Username or email"
            required
            placeholder="Username or email"
            leftIcon="person-outline"
            autoCapitalize="none"
            autoCorrect={false}
            textContentType="username"
            autoComplete="username"
            returnKeyType="next"
          />

          <FormField
            control={control}
            name="password"
            label="Password"
            required
            placeholder="Your password"
            leftIcon="lock-closed-outline"
            secure
            textContentType="password"
            autoComplete="current-password"
            returnKeyType="done"
            onSubmitEditing={() => {
              void submit();
            }}
          />

          <Button
            label="Sign in"
            size="lg"
            fullWidth
            loading={login.isPending}
            onPress={() => {
              void submit();
            }}
            accessibilityHint="Signs in as a platform administrator"
            className="mt-2"
          />
        </View>
      </View>
    </Screen>
  );
}
