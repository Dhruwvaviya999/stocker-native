import { View } from 'react-native';

import { cn } from '@/lib/cn';

import { Skeleton } from './skeleton';

export interface ListSkeletonProps {
  /**
   * How many placeholder rows to draw.
   *
   * Six fills a phone screen without overshooting it. More would keep drawing
   * below the fold, which costs work nobody sees; fewer leaves a gap that reads
   * as "this list is nearly empty" a moment before real rows arrive.
   */
  rows?: number;
  /**
   * `row` for a compact list — notifications, movements, audit.
   * `card` for the taller rows with a status line — products, sales, orders.
   */
  variant?: 'row' | 'card';
  /** What a screen reader hears while this is on screen. */
  label?: string;
  className?: string;
}

/**
 * The shape of a list, drawn before the list arrives.
 *
 * ==================== WHY NOT A SPINNER ====================
 * Every major list in this app used to blank its whole area to a centred
 * spinner. Three things are wrong with that, and only the third is obvious:
 *
 * 1. It throws away what the app already knows. A products list is going to be
 *    rows of a title, a subtitle and a trailing figure whatever the server
 *    says, and drawing that costs nothing.
 * 2. It moves. A spinner sits in the middle of the empty area and the first
 *    row lands at the top, so the eye is pulled from centre to top on every
 *    load. A skeleton puts the first row where the first row will be.
 * 3. It says "wait" rather than "nearly there". The perception literature is
 *    tedious about this and it matches ordinary experience: the same wait feels
 *    shorter when something is taking shape.
 *
 * The pulse comes from `Skeleton`, which reads the platform's reduce-motion
 * setting and stays still when it is on. Nothing here depends on the animation
 * to be understood.
 *
 * ==================== IT IS STILL A LOADING STATE ====================
 * `accessibilityRole="progressbar"` with a real label, exactly like
 * `LoadingState` — a screen reader hears "Loading products", not a description
 * of eighteen grey rectangles. The placeholder rows themselves are hidden from
 * the accessibility tree, because reading them out would be describing the
 * absence of content.
 * =====================================================================
 */
export function ListSkeleton({
  rows = 6,
  variant = 'card',
  label = 'Loading',
  className,
}: ListSkeletonProps) {
  return (
    <View
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel={label}
      className={cn('px-gutter pt-2', className)}
    >
      <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        {Array.from({ length: rows }, (_unused, index) => (
          <View
            key={index}
            // Addressable so a test can assert the SHAPE — how many rows are
            // drawn — without reaching into the bars, which are presentation.
            testID="list-skeleton-row"
            className={cn(
              'flex-row items-center gap-3 border-b border-border py-3',
              // The last row has no rule under it: a list ends by running out
              // of rows, not with a line across the screen.
              index === rows - 1 && 'border-b-0',
            )}
          >
            <Skeleton className={cn('rounded-sm', variant === 'card' ? 'h-10 w-10' : 'h-8 w-8')} />

            <View className="flex-1 gap-2">
              {/*
                Deliberately uneven widths. Rows of identical bars read as a
                loading GRAPHIC; varying them reads as text that has not
                arrived yet, which is what it is.
              */}
              <Skeleton className={cn('h-3.5 rounded-xs', index % 2 === 0 ? 'w-2/3' : 'w-1/2')} />
              <Skeleton className={cn('h-3 rounded-xs', index % 3 === 0 ? 'w-2/5' : 'w-1/3')} />
            </View>

            {variant === 'card' ? <Skeleton className="h-5 w-14 rounded-full" /> : null}
          </View>
        ))}
      </View>
    </View>
  );
}
