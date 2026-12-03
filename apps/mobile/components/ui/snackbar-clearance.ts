import { createContext, useContext } from 'react';

/**
 * How far the FAB moves up while a snackbar is showing: the snackbar's height
 * plus a little air, or 0 when none is up. M3 keeps a snackbar from covering
 * the FAB by lifting the FAB above it.
 *
 * Provided by `ToastProvider` (components/feedback), read by `Fab`. It lives
 * here, beside the FAB, so `ui` never imports from `feedback`.
 */
export const SnackbarClearanceContext = createContext(0);

export function useSnackbarClearance(): number {
  return useContext(SnackbarClearanceContext);
}
