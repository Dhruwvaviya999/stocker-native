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
  createdCompanySchema,
  type Company,
  type CompanyMember,
  type CompanyMembership,
  type CompanyRole,
  type CreatedCompany,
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

/**
 * Creates a company user directly. The username is NOT part of the request —
 * the server generates it per role (staff01, staff02...) and returns it.
 */
export interface CreateMemberInput {
  name: string;
  role: CompanyRole;
  password: string;
  /** Optional for company users. Omitted from the body when blank. */
  email?: string;
}

/** Drops a blank optional email so the server never sees `""`. */
function withOptionalEmail<T extends { email?: string }>(input: T): T {
  const email = input.email?.trim();
  if (email === undefined || email === '') {
    const { email: _omitted, ...rest } = input;
    return rest as T;
  }
  return { ...input, email };
}

export async function createCompanyMember(
  companyId: string,
  input: CreateMemberInput,
): Promise<CompanyMember> {
  const payload: unknown = await apiPost(
    `${COMPANIES_BASE}/${companyId}/members`,
    withOptionalEmail(input),
  );
  return companyMemberSchema.parse(payload);
}

/** Sets a new password for a member. The server answers with no payload. */
export async function resetCompanyMemberPassword(
  companyId: string,
  membershipId: string,
  password: string,
): Promise<void> {
  await apiPost(`${COMPANIES_BASE}/${companyId}/members/${membershipId}/password`, { password });
}

/** Every company on the platform. SUPER_ADMIN only (`platform:company_list`). */
export async function fetchAllCompanies(options?: RequestOptions): Promise<Company[]> {
  const payload: unknown = await apiGet(COMPANIES_BASE, options);
  return companySchema.array().parse(payload);
}

export interface CreateCompanyInput {
  name: string;
  code: string;
  admin: {
    name: string;
    password: string;
    email?: string;
  };
}

/**
 * Creates a company together with its first ADMIN (username `admin01`).
 * SUPER_ADMIN only (`platform:company_create`).
 */
export async function createCompany(input: CreateCompanyInput): Promise<CreatedCompany> {
  const payload: unknown = await apiPost(COMPANIES_BASE, {
    name: input.name.trim(),
    code: input.code.trim().toUpperCase(),
    admin: withOptionalEmail(input.admin),
  });
  return createdCompanySchema.parse(payload);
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
