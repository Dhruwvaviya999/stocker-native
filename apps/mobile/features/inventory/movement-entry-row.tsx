import { memo } from 'react';

import { MovementRow } from './movement-row';
import type { MovementEntry } from './transfer-grouping';
import { TransferRow } from './transfer-row';

export interface MovementEntryRowProps {
  entry: MovementEntry;
  hideProduct?: boolean;
}

/**
 * One row of a grouped history feed.
 *
 * A two-branch dispatcher, and it earns its own file because every screen that
 * renders history needs the same choice made the same way. A screen that
 * grouped transfers and a screen that did not would disagree about how many
 * things happened, which is the one thing an audit trail may never do.
 */
function MovementEntryRowComponent({ entry, hideProduct = false }: MovementEntryRowProps) {
  return entry.kind === 'transfer' ? (
    <TransferRow entry={entry} hideProduct={hideProduct} />
  ) : (
    <MovementRow movement={entry.movement} hideProduct={hideProduct} />
  );
}

export const MovementEntryRow = memo(MovementEntryRowComponent);
