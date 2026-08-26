/**
 * Transport for the company endpoints — no state, no storage, no navigation.
 *
 * `apiGet`/`apiPost` have already unwrapped the response envelope, so what
 * arrives here is the `data` payload; `parse` is what turns it from `unknown`
 * into a real type.
 *
 * Note that no function here takes a company id for AUTHORISATION purposes —
 * the ids below address a resource, and the server independently verifies the
 * caller's membership before answering. A client cannot reach another tenant by
 * passing a different id.
 */

import { apiDelete, apiGet, apiPatch, apiPost, type RequestOptions } from '@/lib/api';

import {
  companyMemberSchema,
  companyMembershipSchema,
  companySchema,
  type Company,
  type CompanyMember,
  type CompanyMembership,
  type CompanyRole,
} from './types';

const COMPANIES_BASE = '/api/v1/companies';

/** The companies the caller has an active membership in. Drives the selector. */
export async function fetchMyCompanies(options?: RequestOptions): Promise<CompanyMembership[]> {
  const payload: unknown = await apiGet(`${COMPANIES_BASE}/mine`, options);
  return companyMembershipSchema.array().parse(payload);
}

export async function fetchCompany(companyId: string, options?: RequestOptions): Promise<Company> {
  const payload: unknown = await apiGet(`${COMPANIES_BASE}/${companyId}`, options);
  return companySchema.parse(payload);
}

export async function updateCompany(companyId: string, name: string): Promise<Company> {
  const payload: unknown = await apiPatch(`${COMPANIES_BASE}/${companyId}`, { name });
  return companySchema.parse(payload);
}

export async function fetchCompanyMembers(companyId: string, options?: RequestOptions): Promise<CompanyMember[]> {
  const payload: unknown = await apiGet(`${COMPANIES_BASE}/${companyId}/members`, options);
  return companyMemberSchema.array().parse(payload);
}

export interface AddMemberInput {
  email: string;
  role: CompanyRole;
}

export async function addCompanyMember(
  companyId: string,
  input: AddMemberInput,
): Promise<CompanyMember> {
  const payload: unknown = await apiPost(`${COMPANIES_BASE}/${companyId}/members`, input);
  return companyMemberSchema.parse(payload);
}

export interface UpdateMemberInput {
  role?: CompanyRole;
  isActive?: boolean;
}

export async function updateCompanyMember(
  companyId: string,
  membershipId: string,
  input: UpdateMemberInput,
): Promise<CompanyMember> {
  const payload: unknown = await apiPatch(
    `${COMPANIES_BASE}/${companyId}/members/${membershipId}`,
    input,
  );
  return companyMemberSchema.parse(payload);
}

/** Idempotent on the server; the response carries no payload worth parsing. */
export async function removeCompanyMember(
  companyId: string,
  membershipId: string,
): Promise<void> {
  await apiDelete(`${COMPANIES_BASE}/${companyId}/members/${membershipId}`);
}
