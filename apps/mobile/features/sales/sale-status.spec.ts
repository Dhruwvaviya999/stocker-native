/**
 * How a sale's status is coloured.
 *
 * `primary` is the neutral ink action colour, kept for actions and selection, so no
 * status may wear it: a confirmed sale would read as something to tap. A
 * neutral, live state is `info`.
 */

import { SALE_STATUS_TONE } from './sale-status';

describe('SALE_STATUS_TONE', () => {
  it('shows a confirmed sale, a live commitment, in the neutral info tone', () => {
    expect(SALE_STATUS_TONE.CONFIRMED).toBe('info');
  });

  it('never colours a status with the primary action colour', () => {
    expect(Object.values(SALE_STATUS_TONE)).not.toContain('primary');
  });
});
