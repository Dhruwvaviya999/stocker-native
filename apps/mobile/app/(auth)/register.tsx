import Ionicons from '@expo/vector-icons/Ionicons';
import { useRouter } from 'expo-router';
import { useForm } from 'react-hook-form';
import { View } from 'react-native';

import { FormField } from '@/components/form';
import { Screen } from '@/components/layout';
import { Button, Text } from '@/components/ui';
import { registerSchema, useRegister, type RegisterValues } from '@/features/auth';
import { useThemeColors } from '@/lib/theme';
import { zodResolver } from '@/lib/validation';

/** Mirrors the server policy, shown before submission rather than only as an error. */
const PASSWORD_HINT = 'At least 8 characters, with an uppercase letter and a number';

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

export default function RegisterScreen() {
  const router = useRouter();
  const register = useRegister();

  // The schema is only the first gate — the API re-validates everything and its
  // answer is what surfaces in the banner above the fields.
  const { control, handleSubmit } = useForm<RegisterValues>({
    resolver: zodResolver(registerSchema),
    mode: 'onTouched',
    defaultValues: { name: '', email: '', password: '', confirmPassword: '' },
  });

  // Registering starts the session, which flips `(auth)/_layout` into a
  // redirect. Navigating from here as well would race that redirect.
  const submit = handleSubmit((values) => {
    register.mutate(values);
  });

  return (
    <Screen scroll padded keyboardAvoiding edges={['top', 'bottom']}>
      <View className="flex-1 justify-center gap-8 py-10">
        <View className="gap-2">
          <Text variant="display" accessibilityRole="header">
            Create your account
          </Text>
          <Text variant="body" tone="muted">
            Set up the workspace you will track inventory in
          </Text>
        </View>

        <View className="gap-4">
          {register.errorMessage ? <FormError message={register.errorMessage} /> : null}

          <FormField
            control={control}
            name="name"
            label="Name"
            required
            placeholder="Jane Cooper"
            leftIcon="person-outline"
            autoCapitalize="words"
            autoCorrect={false}
            textContentType="name"
            autoComplete="name"
            returnKeyType="next"
          />

          <FormField
            control={control}
            name="email"
            label="Email"
            required
            placeholder="you@company.com"
            leftIcon="mail-outline"
            keyboardType="email-address"
            autoCapitalize="none"
            autoCorrect={false}
            textContentType="emailAddress"
            autoComplete="email"
            returnKeyType="next"
          />

          <FormField
            control={control}
            name="password"
            label="Password"
            required
            hint={PASSWORD_HINT}
            placeholder="Create a password"
            leftIcon="lock-closed-outline"
            secure
            textContentType="newPassword"
            autoComplete="new-password"
            returnKeyType="next"
          />

          <FormField
            control={control}
            name="confirmPassword"
            label="Confirm password"
            required
            placeholder="Repeat your password"
            leftIcon="lock-closed-outline"
            secure
            textContentType="newPassword"
            autoComplete="new-password"
            returnKeyType="done"
            onSubmitEditing={() => {
              void submit();
            }}
          />

          <Button
            label="Create account"
            size="lg"
            fullWidth
            loading={register.isPending}
            onPress={() => {
              void submit();
            }}
            accessibilityHint="Creates your account with the details entered above"
            className="mt-2"
          />
        </View>

        <View className="flex-row flex-wrap items-center justify-center">
          <Text variant="bodySm" tone="muted">
            Already have an account?
          </Text>
          <Button
            label="Sign in"
            variant="ghost"
            onPress={() => {
              // Popping back keeps login and register from stacking on each
              // other; `replace` covers arriving here directly via a deep link.
              if (router.canGoBack()) {
                router.back();
              } else {
                router.replace('/login');
              }
            }}
            accessibilityHint="Opens the sign in screen"
          />
        </View>
      </View>
    </Screen>
  );
}
