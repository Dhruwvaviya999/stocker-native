/**
 * Presentation formatting — the layer between what the API sends and what a
 * person reads.
 *
 * Everything here is pure, testable without a renderer, and independent of any
 * one feature. That last part is the point: `formatPaise` lived under
 * `features/catalog/` while eight screens across sales, purchasing, reports and
 * the dashboard imported it, which made a shared utility look like a catalog
 * detail and invited the next domain to write its own.
 *
 * @see `apps/mobile/docs/design-system.md`
 */

export {
  formatDate,
  formatDateTime,
  formatDayHeading,
  formatRelativeTime,
  formatShortDate,
  formatTime,
  formatUpdatedAt,
} from './datetime';

export { formatPaise, inputToPaise, paiseToInput, MAX_PRICE_PAISE } from './money';

export { formatCount, formatProgress, formatQuantity, plural } from './quantity';
