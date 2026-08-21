import { Image, View, type ImageSourcePropType } from 'react-native';

import { cn } from '@/lib/cn';

import { Text, type TextVariant } from './text';

export type AvatarSize = 'xs' | 'sm' | 'md' | 'lg';

type SizeSpec = { container: string; label: TextVariant };

const SIZE: Record<AvatarSize, SizeSpec> = {
  xs: { container: 'h-6 w-6', label: 'caption' },
  sm: { container: 'h-8 w-8', label: 'caption' },
  md: { container: 'h-10 w-10', label: 'label' },
  lg: { container: 'h-14 w-14', label: 'heading' },
};

/** Up to two initials; tolerates empty, whitespace-only and single-word names. */
function initialsOf(name: string | undefined): string {
  const words = (name ?? '').trim().split(/\s+/).filter(Boolean);
  const first = words[0];
  if (!first) return '';

  const last = words.length > 1 ? words[words.length - 1] : undefined;
  return `${first.charAt(0)}${last ? last.charAt(0) : ''}`.toUpperCase();
}

export interface AvatarProps {
  name?: string;
  source?: ImageSourcePropType;
  size?: AvatarSize;
  className?: string;
}

export function Avatar({ name, source, size = 'md', className }: AvatarProps) {
  const dimensions = SIZE[size];
  const initials = initialsOf(name);
  const label = name?.trim() ? `${name.trim()}, avatar` : 'Avatar';

  return (
    <View
      accessible
      accessibilityRole="image"
      accessibilityLabel={label}
      className={cn(
        'items-center justify-center overflow-hidden rounded-full bg-primary-subtle',
        dimensions.container,
        className,
      )}
    >
      {source ? (
        <Image source={source} resizeMode="cover" className="h-full w-full" />
      ) : (
        <Text variant={dimensions.label} weight="semibold" tone="primary">
          {initials}
        </Text>
      )}
    </View>
  );
}
