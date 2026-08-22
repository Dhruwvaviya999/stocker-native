/**
 * Form validation for the company-administration screens.
 *
 * These rules exist to give immediate, readable feedback — the server remains
 * the authority on every one of them and re-validates each request. Nothing
 * here is a security control; it is UX only.
 */

import { emailSchema, requiredString, z } from '@/lib/validation';

import { companyRoleSchema } from './types';

const COMPANY_NAME_MAX_LENGTH = 120;

/**
 * Adding a member.
 *
 * `role` is the client-side mirror of the server's `CompanyRole`, so SUPER_ADMIN
 * is not expressible here either — the picker cannot offer it and a crafted
 * payload fails this schema before it is ever sent.
 */
export const addMemberSchema = z.object({
  email: emailSchema,
  role: companyRoleSchema,
});

export const companyProfileSchema = z.object({
  name: requiredString('Company name', COMPANY_NAME_MAX_LENGTH),
});

export type AddMemberValues = z.infer<typeof addMemberSchema>;
export type CompanyProfileValues = z.infer<typeof companyProfileSchema>;
