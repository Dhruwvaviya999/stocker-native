import { View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';

import { SheetTextInput } from '@/components/overlay';
import { Pressable } from '@/components/ui';
import { MIN_TOUCH_TARGET, typography } from '@/constants/theme';
import { cn } from '@/lib/cn';
import { useThemeColors } from '@/lib/theme';

/** M3 search bar: 56px tall, 24px icons. */
const BAR_HEIGHT = 56;
const ICON_SIZE = 24;
/** Grows the clear icon's 24pt box out to the 44pt minimum touch target. */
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
 * The Material 3 search bar: a 56px pill with a leading search icon and a
 * clear button once there is text. Deliberately not built on `Field` — it
 * carries no label, hint or error, and sits inline in toolbars and list headers.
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
      className={cn('flex-row items-center rounded-full bg-surface-secondary px-[16px]', className)}
      style={{ height: BAR_HEIGHT }}
    >
      <Ionicons name="search" size={ICON_SIZE} color={colors.muted} />

      <SheetTextInput
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder}
        placeholderTextColor={colors.muted}
        selectionColor={colors.primary}
        returnKeyType="search"
        // We render our own clear button so the affordance is identical on both platforms.
        clearButtonMode="never"
        autoFocus={autoFocus}
        autoCapitalize="none"
        autoCorrect={false}
        accessibilityLabel={placeholder}
        style={{
          flex: 1,
          marginLeft: 16,
          padding: 0,
          fontSize: typography.body.fontSize,
          lineHeight: typography.body.lineHeight,
          color: colors.foreground,
        }}
      />

      {value.length > 0 ? (
        <Pressable
          onPress={handleClear}
          hitSlop={ICON_HIT_SLOP}
          accessibilityRole="button"
          accessibilityLabel="Clear search"
          className="ml-[16px] active:opacity-60"
        >
          <Ionicons name="close" size={ICON_SIZE} color={colors.muted} />
        </Pressable>
      ) : null}
    </View>
  );
}
