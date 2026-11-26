import Ionicons from '@expo/vector-icons/Ionicons';
import { useRouter } from 'expo-router';
import { useForm } from 'react-hook-form';
import { View } from 'react-native';

import { FormField } from '@/components/form';
import { Screen } from '@/components/layout';
import { Button, Text } from '@/components/ui';
import { loginSchema, useLogin, type LoginValues } from '@/features/auth';
import { useThemeColors } from '@/lib/theme';
import { zodResolver } from '@/lib/validation';

const ERROR_ICON_SIZE = 18;

/**
 * Inline, in-flow failure banner — not a Modal or a toast. The message stays on
 * screen next to the form the user has to correct, and is announced when it
 * appears rather than stealing focus.
 */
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
 * Company sign-in: company code + username + password.
 *
 * There is no sign-up. Company users are created by their company's
 * administrator, and companies by the platform admin — who signs in on the
 * separate platform screen linked at the bottom.
 */
export default function LoginScreen() {
  const router = useRouter();
  const login = useLogin();

  const { control, handleSubmit } = useForm<LoginValues>({
    resolver: zodResolver(loginSchema),
    mode: 'onTouched',
    defaultValues: { companyCode: '', username: '', password: '' },
  });

  // A successful sign-in starts the session, which flips `(auth)/_layout` into a
  // redirect. Navigating from here as well would race that redirect.
  const submit = handleSubmit((values) => {
    login.mutate(values);
  });

  return (
    <Screen scroll padded keyboardAvoiding edges={['top', 'bottom']}>
      <View className="flex-1 justify-center gap-8 py-10">
        <View className="gap-2">
          <Text variant="display" accessibilityRole="header">
            Stocker
          </Text>
          <Text variant="body" tone="muted">
            Sign in to your company workspace
          </Text>
        </View>

        <View className="gap-4">
          {login.errorMessage ? <FormError message={login.errorMessage} /> : null}

          <FormField
            control={control}
            name="companyCode"
            label="Company code"
            required
            placeholder="e.g. STEP"
            leftIcon="business-outline"
            autoCapitalize="characters"
            autoCorrect={false}
            autoComplete="off"
            returnKeyType="next"
          />

          <FormField
            control={control}
            name="username"
            label="Username"
            required
            placeholder="e.g. staff01"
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
            accessibilityHint="Signs in with the company code, username and password entered above"
            className="mt-2"
          />
        </View>

        <View className="items-center">
          <Button
            label="Platform admin login"
            variant="ghost"
            size="sm"
            onPress={() => router.push('/platform-login')}
            accessibilityHint="Opens the sign-in screen for platform administrators"
          />
        </View>
      </View>
    </Screen>
  );
}
