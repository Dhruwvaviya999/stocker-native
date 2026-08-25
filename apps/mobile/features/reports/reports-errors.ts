/**
 * Turning a refused report into a sentence worth reading.
 *
 * Short, because these are rendered inside a section rather than on a screen of
 * their own — there is room for one line, and it has to say what to do.
 */

import { getUserMessage, normalizeError } from '@/lib/api';

export function getReportErrorMessage(error: unknown): string {
  const normalized = normalizeError(error);

  /*
   * The server's own wording is preferred for the two range refusals, because it
   * names the specific problem — "The end of the range must be after the start"
   * — and a generic sentence would leave somebody guessing which of the two
   * dates they got wrong.
   */
  if (
    normalized.code === 'REPORT_INVALID_RANGE' ||
    normalized.code === 'REPORT_INVALID_GROUPING'
  ) {
    const message = normalized.message.trim();
    if (message !== '') return message;
  }

  // A report the caller may not see is not a broken report. Saying "something
  // went wrong" would send them looking for a fault that does not exist.
  if (normalized.code === 'PERMISSION_DENIED' || normalized.code === 'FORBIDDEN') {
    return 'You do not have access to this report.';
  }

  return getUserMessage(normalized);
}

/**
 * Whether a failure is worth offering a retry for.
 *
 * A permission refusal will refuse again, and a button that reliably does
 * nothing is worse than no button.
 */
export function isRetryable(error: unknown): boolean {
  const code = normalizeError(error).code;
  return code !== 'PERMISSION_DENIED' && code !== 'FORBIDDEN' && code !== 'VALIDATION_ERROR';
}
