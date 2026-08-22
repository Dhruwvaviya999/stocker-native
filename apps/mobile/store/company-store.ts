import { create } from 'zustand';

// Type-only imports: erased at compile time, so the store <-> feature pair
// never forms a runtime require cycle.
import type { CompanyMembership } from '@/features/companies/types';

export interface CompanyState {
  /** Every company the user may enter, from `/auth/me`. */
  companies: CompanyMembership[];
  /** Which one is selected. An id rather than the object, so it cannot go stale. */
  activeCompanyId: string | null;
  /**
   * Effective permissions for the active company, as the server computed them.
   *
   * Used ONLY to decide what to render — a hidden button is a courtesy, not a
   * control. The server recomputes and enforces the same set on every request,
   * so a client that lied about this would simply get a 403.
   */
  permissions: ReadonlySet<string>;

  setCompanies: (companies: CompanyMembership[]) => void;
  setActiveCompanyId: (companyId: string | null) => void;
  setPermissions: (permissions: readonly string[]) => void;
  clear: () => void;
}

const EMPTY_PERMISSIONS: ReadonlySet<string> = new Set<string>();

/**
 * Tenant state for the UI: which companies the user can enter, which one they
 * are in, and what they may do there.
 *
 * Kept separate from the auth store because the two answer different questions
 * and change at different times — signing in replaces the whole session, while
 * switching company leaves it entirely intact.
 */
export const useCompanyStore = create<CompanyState>()((set) => ({
  companies: [],
  activeCompanyId: null,
  permissions: EMPTY_PERMISSIONS,

  setCompanies: (companies) =>
    set((state) => ({
      companies,
      // Drop a selection that is no longer available — a revoked membership or
      // a suspended company would otherwise leave the app pointing at a tenant
      // every request is about to be refused for.
      activeCompanyId:
        state.activeCompanyId !== null &&
        companies.some((entry) => entry.company.id === state.activeCompanyId)
          ? state.activeCompanyId
          : null,
    })),

  setActiveCompanyId: (activeCompanyId) => set({ activeCompanyId }),
  setPermissions: (permissions) => set({ permissions: new Set(permissions) }),
  clear: () => set({ companies: [], activeCompanyId: null, permissions: EMPTY_PERMISSIONS }),
}));

/**
 * Narrow selectors. A screen that only needs the active company must not
 * re-render when the permission set is replaced, and vice versa.
 */
export function useCompanies(): CompanyMembership[] {
  return useCompanyStore((state) => state.companies);
}

export function useActiveCompanyId(): string | null {
  return useCompanyStore((state) => state.activeCompanyId);
}

/**
 * The active membership, resolved from the list.
 *
 * Derived rather than stored so there is one copy of each company's data: a
 * role change arriving in a refreshed list is reflected here immediately,
 * with no second value to keep in step.
 */
export function useActiveCompany(): CompanyMembership | null {
  return useCompanyStore(
    (state) =>
      state.companies.find((entry) => entry.company.id === state.activeCompanyId) ?? null,
  );
}

/**
 * Whether the UI should offer an action.
 *
 * NOT an authorisation check — it decides what to draw. Every one of these
 * questions is asked again, authoritatively, by the server.
 */
export function useHasPermission(permission: string): boolean {
  return useCompanyStore((state) => state.permissions.has(permission));
}

export interface CompanyStoreActions {
  setCompanies: (companies: CompanyMembership[]) => void;
  setActiveCompanyId: (companyId: string | null) => void;
  setPermissions: (permissions: readonly string[]) => void;
  clear: () => void;
}

/**
 * Actions for callers that are not React components — the Axios layer reads the
 * active company from an interceptor, and the session bridge writes the whole
 * slice after `/auth/me`. Action identities are stable for the store's
 * lifetime, so this is safe to call on every invocation.
 */
export function getCompanyStoreActions(): CompanyStoreActions {
  const { setCompanies, setActiveCompanyId, setPermissions, clear } = useCompanyStore.getState();
  return { setCompanies, setActiveCompanyId, setPermissions, clear };
}

/** The active company id, for non-React callers such as the Axios interceptor. */
export function getActiveCompanyId(): string | null {
  return useCompanyStore.getState().activeCompanyId;
}
