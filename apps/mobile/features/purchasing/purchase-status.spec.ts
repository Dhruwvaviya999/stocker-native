/**
 * How a purchase order's status is coloured.
 *
 * `primary` is the neutral ink action colour, kept for actions and selection, so no
 * status may wear it: a placed order would read as something to tap. A neutral,
 * live state is `info`.
 */

import { PURCHASE_STATUS_TONE } from './purchase-status';

describe('PURCHASE_STATUS_TONE', () => {
  it('shows a pending order, a live commitment, in the neutral info tone', () => {
    expect(PURCHASE_STATUS_TONE.PENDING).toBe('info');
  });

  it('never colours a status with the primary action colour', () => {
    expect(Object.values(PURCHASE_STATUS_TONE)).not.toContain('primary');
  });
});
