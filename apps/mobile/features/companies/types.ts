import { z } from 'zod';

/**
 * Wire shapes for `/api/v1/companies/*`, as they arrive after the response
 * envelope has been unwrapped.
 *
 * Schema first, type second: the network is the one boundary where TypeScript's
 * guarantees stop, so every payload is parsed rather than asserted — a role the
 * app has never heard of must fail loudly here, not silently unlock a screen.
 */

/**
 * Authority INSIDE one company. Deliberately excludes SUPER_ADMIN, which is a
 * platform role and is never a company membership — mirroring the server's
 * `CompanyRole` enum exactly.
 */
export const companyRoleSchema = z.enum(['ADMIN', 'MANAGER', 'STAFF']);

export const companySchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  slug: z.string(),
  isActive: z.boolean(),
});

/** A company plus what the caller is inside it. */
export const companyMembershipSchema = z.object({
  company: companySchema,
  membershipId: z.string().min(1),
  role: companyRoleSchema,
  isActive: z.boolean(),
});

/** One row of a company's member list. */
export const companyMemberSchema = z.object({
  id: z.string().min(1),
  user: z.object({
    id: z.string().min(1),
    name: z.string(),
    email: z.string(),
  }),
  role: companyRoleSchema,
  isActive: z.boolean(),
  createdAt: z.string(),
});

export type CompanyRole = z.infer<typeof companyRoleSchema>;
export type Company = z.infer<typeof companySchema>;
export type CompanyMembership = z.infer<typeof companyMembershipSchema>;
export type CompanyMember = z.infer<typeof companyMemberSchema>;

/**
 * How each role reads to a person, and what it actually allows.
 *
 * One definition for every surface that names a role — the member list, the
 * role picker, the account card — so a label can never drift between screens.
 * SUPER_ADMIN is absent because it is not offered as a company role anywhere.
 */
export const COMPANY_ROLE_LABEL: Readonly<Record<CompanyRole, string>> = {
  ADMIN: 'Admin',
  MANAGER: 'Manager',
  STAFF: 'Staff',
};

export const COMPANY_ROLE_DESCRIPTION: Readonly<Record<CompanyRole, string>> = {
  ADMIN: 'Full company administration, including members',
  MANAGER: 'Manage daily operations and reporting',
  STAFF: 'Perform assigned operational tasks',
};

/** Most privileged first, which is the order a role picker should offer. */
export const ASSIGNABLE_COMPANY_ROLES: readonly CompanyRole[] = ['ADMIN', 'MANAGER', 'STAFF'];
