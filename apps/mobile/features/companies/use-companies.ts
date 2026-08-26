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
  addCompanyMember,
  fetchCompanyMembers,
  removeCompanyMember,
  updateCompany,
  updateCompanyMember,
  type AddMemberInput,
  type UpdateMemberInput,
} from './api';
import type { Company, CompanyMember } from './types';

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

export function useAddCompanyMember(): CompanyMutationResult<AddMemberInput, CompanyMember> {
  const queryClient = useQueryClient();
  const active = useActiveCompany();
  const companyId = active?.company.id ?? '';

  const mutation = useMutation<CompanyMember, Error, AddMemberInput>({
    mutationFn: (input) => addCompanyMember(companyId, input),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: companyKeys.members(companyId) }),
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
