import { TextInput as RNTextInput, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';

import { Pressable } from '@/components/ui';
import { MIN_TOUCH_TARGET } from '@/constants/theme';
import { cn } from '@/lib/cn';
import { useThemeColors } from '@/lib/theme';

const ICON_SIZE = 18;
/** Grows the icon's 18pt box out to the 44pt minimum touch target. */
const ICON_HIT_SLOP = (MIN_TOUCH_TARGET - ICON_SIZE) / 2;

export interface SearchInputProps {
  value: string;
  onChangeText: (v: string) => void;
  placeholder?: string;
  onClear?: () => void;
  autoFocus?: boolean;
  className?: string;
}

/**
 * Search affordance. Deliberately not built on `Field` — it carries no label,
 * hint or error, and sits inline in toolbars and list headers.
 */
export function SearchInput({
  value,
  onChangeText,
  placeholder = 'Search',
  onClear,
  autoFocus,
  className,
}: SearchInputProps) {
  const colors = useThemeColors();

  function handleClear() {
    if (onClear) {
      onClear();
      return;
    }
    onChangeText('');
  }

  return (
    <View
      accessibilityRole="search"
      className={cn(
        // M3 search bar: a pill with 16px ends, so the icon clears the curve.
        'h-touch-min flex-row items-center rounded-full bg-surface-secondary px-4',
        className,
      )}
    >
      <Ionicons name="search" size={ICON_SIZE} color={colors.subtle} />

      <RNTextInput
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder}
        placeholderTextColor={colors.subtle}
        selectionColor={colors.primary}
        returnKeyType="search"
        // We render our own clear button so the affordance is identical on both platforms.
        clearButtonMode="never"
        autoFocus={autoFocus}
        autoCapitalize="none"
        autoCorrect={false}
        accessibilityLabel={placeholder}
        className="ml-2 flex-1 p-0 text-body text-foreground"
      />

      {value.length > 0 ? (
        <Pressable
          onPress={handleClear}
          hitSlop={ICON_HIT_SLOP}
          accessibilityRole="button"
          accessibilityLabel="Clear search"
          className="ml-2 active:opacity-60"
        >
          <Ionicons name="close-circle" size={ICON_SIZE} color={colors.subtle} />
        </Pressable>
      ) : null}
    </View>
  );
}
