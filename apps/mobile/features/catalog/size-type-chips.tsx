import { ScrollView, View } from 'react-native';

import { Chip } from '@/components/ui';
import { cn } from '@/lib/cn';

import { SIZE_TYPE_LABEL, SIZE_TYPES, type SizeType } from './variant-label';

export interface SizeTypeChipsProps {
  /** `null` is "All" — only offered when `includeAll` is set. */
  value: SizeType | null;
  onChange: (value: SizeType | null) => void;
  /** Filters offer "All"; the variant editor must pick one. */
  includeAll?: boolean;
  /** Horizontal scroll with edge gutters, for list toolbars. */
  scrollable?: boolean;
  className?: string;
}

/** BIG / SMALL (and optionally All), as one row of chips. */
export function SizeTypeChips({
  value,
  onChange,
  includeAll = false,
  scrollable = false,
  className,
}: SizeTypeChipsProps) {
  const chips = (
    <View className="flex-row gap-2" accessibilityRole="radiogroup">
      {includeAll ? (
        <Chip
          label="All sizes"
          selected={value === null}
          accessibilityLabel="All size types"
          onPress={() => {
            onChange(null);
          }}
        />
      ) : null}
      {SIZE_TYPES.map((option) => (
        <Chip
          key={option}
          label={SIZE_TYPE_LABEL[option]}
          selected={value === option}
          accessibilityLabel={`Size type ${SIZE_TYPE_LABEL[option]}`}
          onPress={() => {
            onChange(option);
          }}
        />
      ))}
    </View>
  );

  if (!scrollable) {
    return <View className={className}>{chips}</View>;
  }

  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={{ paddingHorizontal: 16 }}
      className={cn('grow-0', className)}
    >
      {chips}
    </ScrollView>
  );
}
