/**
 * Binds the persisted cache to the active company's lifetime.
 *
 * Renders nothing. Mounted once, high in the tree, it restores the persisted
 * slice when a company becomes active and keeps mirroring it until that company
 * stops being active — at which point it stops, flushes, and (if another
 * company took over) starts again for the new one.
 *
 * Deliberately does NOT gate rendering on the restore. A storage read is a few
 * milliseconds and the screens all have loading states; blocking the whole app
 * behind an I/O call to save one frame of skeleton would be the wrong trade,
 * and it would put a disk read on the critical path of every company switch.
 */

import { useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';

import { useActiveCompanyId } from '@/store/company-store';

import { restorePersistedCache, startCachePersistence } from './persist';

export function QueryCachePersistence(): null {
  const client = useQueryClient();
  const companyId = useActiveCompanyId();

  useEffect(() => {
    if (companyId === null) return;

    let cancelled = false;
    let stop: (() => void) | null = null;

    void (async () => {
      // Restore BEFORE subscribing, so the first throttled write cannot
      // overwrite a good record with the empty cache it is about to fill.
      await restorePersistedCache(client, companyId);
      if (cancelled) return;
      stop = startCachePersistence(client, companyId);
    })();

    return () => {
      cancelled = true;
      stop?.();
    };
  }, [client, companyId]);

  return null;
}
