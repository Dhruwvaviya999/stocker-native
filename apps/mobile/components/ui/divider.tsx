import { View } from 'react-native';

import { cn } from '@/lib/cn';

export type DividerOrientation = 'horizontal' | 'vertical';

export interface DividerProps {
  orientation?: DividerOrientation;
  /** Indents the line by one gutter so it lines up with list text, not the card edge. */
  inset?: boolean;
  className?: string;
}

function lineClass(orientation: DividerOrientation, inset: boolean): string {
  // `self-stretch` rather than `w-full`/`h-full`: stretching subtracts the inset
  // margin instead of overflowing by it, and a vertical rule has no parent height
  // to resolve a percentage against.
  if (orientation === 'vertical') return 'w-px self-stretch';
  return inset ? 'h-px self-stretch ml-gutter' : 'h-px w-full';
}

export function Divider({ orientation = 'horizontal', inset = false, className }: DividerProps) {
  return (
    <View
      accessible={false}
      accessibilityRole="none"
      importantForAccessibility="no"
      className={cn('bg-border', lineClass(orientation, inset), className)}
    />
  );
}
