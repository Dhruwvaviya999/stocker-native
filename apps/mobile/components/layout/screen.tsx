import type { ReactElement, ReactNode } from 'react';
import {
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  View,
  type RefreshControlProps,
  type ViewStyle,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { cn } from '@/lib/cn';

export type ScreenEdge = 'top' | 'bottom' | 'left' | 'right';

export interface ScreenProps {
  children: ReactNode;
  scroll?: boolean;
  padded?: boolean;
  edges?: readonly ScreenEdge[];
  refreshControl?: ReactElement;
  keyboardAvoiding?: boolean;
  className?: string;
  contentClassName?: string;
}

/**
 * Insets are applied per edge rather than via `<SafeAreaView>` so a screen can
 * opt out of one. `bottom` is excluded by default because the tab bar owns it.
 */
const DEFAULT_EDGES: readonly ScreenEdge[] = ['top'];

export function Screen({
  children,
  scroll = false,
  padded = true,
  edges = DEFAULT_EDGES,
  refreshControl,
  keyboardAvoiding = false,
  className,
  contentClassName,
}: ScreenProps) {
  const insets = useSafeAreaInsets();

  const safeAreaPadding: ViewStyle = {
    paddingTop: edges.includes('top') ? insets.top : 0,
    paddingBottom: edges.includes('bottom') ? insets.bottom : 0,
    paddingLeft: edges.includes('left') ? insets.left : 0,
    paddingRight: edges.includes('right') ? insets.right : 0,
  };

  const contentClasses = cn(padded && 'px-gutter', contentClassName);

  // Screens that render a long or unbounded list must use a FlatList directly
  // instead of `scroll` — virtualisation is what keeps inventory lists usable.
  const body = scroll ? (
    <ScrollView
      className="flex-1"
      contentContainerClassName={cn('grow', contentClasses)}
      keyboardShouldPersistTaps="handled"
      showsVerticalScrollIndicator={false}
      // RN narrows this prop to a RefreshControl element; the public API stays generic.
      refreshControl={refreshControl as ReactElement<RefreshControlProps> | undefined}
    >
      {children}
    </ScrollView>
  ) : (
    <View className={cn('flex-1', contentClasses)}>{children}</View>
  );

  return (
    <View className={cn('flex-1 bg-background', className)} style={safeAreaPadding}>
      {keyboardAvoiding ? (
        <KeyboardAvoidingView
          className="flex-1"
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        >
          {body}
        </KeyboardAvoidingView>
      ) : (
        body
      )}
    </View>
  );
}
