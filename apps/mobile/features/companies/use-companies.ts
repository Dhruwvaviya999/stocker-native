/**
 * React bindings for the companies slice.
 *
 * The company LIST lives in the Zustand store, populated once by the session
 * bridge — it is session state, not a screen's data, and every screen needs it.
 * Everything else here is ordinary server state and belongs to React Query.
 */

import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseMutationResult,
  type UseQueryResult,
} from '@tanstack/react-query';

import { selectCompany } from '@/features/auth';
import { getUserMessage, normalizeError } from '@/lib/api';
import { companyKeys } from '@/lib/query';
import { useActiveCompany } from '@/store/company-store';

import {
  createCompany,
  createCompanyMember,
  fetchAllCompanies,
  fetchCompanyMembers,
  removeCompanyMember,
  resetCompanyMemberPassword,
  updateCompany,
  updateCompanyMember,
  type CreateCompanyInput,
  type CreateMemberInput,
  type UpdateMemberInput,
} from './api';
import type { Company, CompanyMember, CreatedCompany } from './types';

/** A ready-to-render message, so a screen never reaches for the error funnel. */
function toErrorMessage(error: Error | null): string | null {
  return error === null ? null : getUserMessage(normalizeError(error));
}

export type CompanyMutationResult<TVariables, TData> = UseMutationResult<
  TData,
  Error,
  TVariables
> & {
  readonly errorMessage: string | null;
};

/**
 * The active company's members.
 *
 * Keyed by company id, so switching company reads a different cache entry
 * rather than briefly showing the previous tenant's people. Disabled when there
 * is no active company or the caller cannot manage members — the request would
 * only come back 403.
 */
export function useCompanyMembers(enabled: boolean): UseQueryResult<CompanyMember[], Error> {
  const active = useActiveCompany();
  const companyId = active?.company.id ?? null;

  return useQuery({
    queryKey: companyKeys.members(companyId ?? 'none'),
    queryFn: ({ signal }) => fetchCompanyMembers(companyId ?? '', { signal }),
    enabled: enabled && companyId !== null,
  });
}

/**
 * Creates a company user. The resolved value carries the server-generated
 * username, which the screen shows so the admin can pass it on.
 */
export function useCreateCompanyMember(): CompanyMutationResult<CreateMemberInput, CompanyMember> {
  const queryClient = useQueryClient();
  const active = useActiveCompany();
  const companyId = active?.company.id ?? '';

  const mutation = useMutation<CompanyMember, Error, CreateMemberInput>({
    mutationFn: (input) => createCompanyMember(companyId, input),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: companyKeys.members(companyId) }),
  });

  return { ...mutation, errorMessage: toErrorMessage(mutation.error) };
}

export interface ResetMemberPasswordVariables {
  membershipId: string;
  password: string;
}

/** Sets a member's password. Nothing cached changes, so nothing is invalidated. */
export function useResetMemberPassword(): CompanyMutationResult<
  ResetMemberPasswordVariables,
  void
> {
  const active = useActiveCompany();
  const companyId = active?.company.id ?? '';

  const mutation = useMutation<void, Error, ResetMemberPasswordVariables>({
    mutationFn: ({ membershipId, password }) =>
      resetCompanyMemberPassword(companyId, membershipId, password),
  });

  return { ...mutation, errorMessage: toErrorMessage(mutation.error) };
}

/**
 * Every company on the platform — SUPER_ADMIN only. Not company-scoped, so it
 * is keyed outside any company id.
 */
export function usePlatformCompanies(enabled: boolean): UseQueryResult<Company[], Error> {
  return useQuery({
    queryKey: companyKeys.platform(),
    queryFn: ({ signal }) => fetchAllCompanies({ signal }),
    enabled,
  });
}

/**
 * The members of any company, for a platform admin (SUPER_ADMIN), who belongs
 * to none — so the company comes from the caller, not the active company.
 * Same cache entry as `useCompanyMembers` for that id: it is the same list.
 * Callers disable it for a suspended company, which the server refuses to
 * everyone.
 */
export function usePlatformCompanyMembers(
  companyId: string | undefined,
  enabled: boolean,
): UseQueryResult<CompanyMember[], Error> {
  return useQuery({
    queryKey: companyKeys.members(companyId ?? 'none'),
    queryFn: ({ signal }) => fetchCompanyMembers(companyId ?? '', { signal }),
    enabled: enabled && companyId !== undefined && companyId !== '',
  });
}

/**
 * Sets the password of a member of any company, for a platform admin: the way
 * out when a company's only admin is locked out, or the account also signs in
 * to another company and so is refused to that company's own admins.
 *
 * Refreshes the members list although a password is not on it: a platform
 * admin sees a company rarely, so acting on it is the moment to update it.
 */
export function usePlatformResetMemberPassword(
  companyId: string,
): CompanyMutationResult<ResetMemberPasswordVariables, void> {
  const queryClient = useQueryClient();

  const mutation = useMutation<void, Error, ResetMemberPasswordVariables>({
    mutationFn: ({ membershipId, password }) =>
      resetCompanyMemberPassword(companyId, membershipId, password),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: companyKeys.members(companyId) }),
  });

  return { ...mutation, errorMessage: toErrorMessage(mutation.error) };
}

/** Creates a company and its first admin (SUPER_ADMIN only). */
export function useCreateCompany(): CompanyMutationResult<CreateCompanyInput, CreatedCompany> {
  const queryClient = useQueryClient();

  const mutation = useMutation<CreatedCompany, Error, CreateCompanyInput>({
    mutationFn: createCompany,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: companyKeys.platform() }),
  });

  return { ...mutation, errorMessage: toErrorMessage(mutation.error) };
}

export interface UpdateMemberVariables extends UpdateMemberInput {
  membershipId: string;
}

export function useUpdateCompanyMember(): CompanyMutationResult<
  UpdateMemberVariables,
  CompanyMember
> {
  const queryClient = useQueryClient();
  const active = useActiveCompany();
  const companyId = active?.company.id ?? '';

  const mutation = useMutation<CompanyMember, Error, UpdateMemberVariables>({
    mutationFn: ({ membershipId, ...input }) =>
      updateCompanyMember(companyId, membershipId, input),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: companyKeys.members(companyId) }),
  });

  return { ...mutation, errorMessage: toErrorMessage(mutation.error) };
}

export function useRemoveCompanyMember(): CompanyMutationResult<string, void> {
  const queryClient = useQueryClient();
  const active = useActiveCompany();
  const companyId = active?.company.id ?? '';

  const mutation = useMutation<void, Error, string>({
    mutationFn: (membershipId) => removeCompanyMember(companyId, membershipId),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: companyKeys.members(companyId) }),
  });

  return { ...mutation, errorMessage: toErrorMessage(mutation.error) };
}

export function useUpdateCompany(): CompanyMutationResult<string, Company> {
  const active = useActiveCompany();
  const companyId = active?.company.id ?? '';

  const mutation = useMutation<Company, Error, string>({
    mutationFn: (name) => updateCompany(companyId, name),
    // The company name is session state, not query state — refreshing the whole
    // context is what puts the new name on every screen that shows it.
    onSuccess: () => selectCompany(companyId),
  });

  return { ...mutation, errorMessage: toErrorMessage(mutation.error) };
}

/**
 * Switches the active company.
 *
 * Clears the query cache first: every cached response belongs to the company
 * being left, and rendering it under the new one would show the wrong tenant's
 * data for as long as the first request takes.
 */
export function useSelectCompany(): CompanyMutationResult<string, void> {
  const queryClient = useQueryClient();

  const mutation = useMutation<void, Error, string>({
    mutationFn: async (companyId) => {
      queryClient.clear();
      await selectCompany(companyId);
    },
  });

  return { ...mutation, errorMessage: toErrorMessage(mutation.error) };
}
