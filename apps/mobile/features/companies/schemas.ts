/**
 * Form validation for the company-administration screens.
 *
 * These rules exist to give immediate, readable feedback — the server remains
 * the authority on every one of them and re-validates each request. Nothing
 * here is a security control; it is UX only.
 */

import { passwordSchema } from '@/features/auth/schemas';
import { requiredString, z } from '@/lib/validation';

import { companyRoleSchema } from './types';

const COMPANY_NAME_MAX_LENGTH = 120;
const PERSON_NAME_MAX_LENGTH = 120;
const COMPANY_CODE_MIN_LENGTH = 2;
const COMPANY_CODE_MAX_LENGTH = 12;

/** Mirrors the server: uppercase letters and digits only. */
const COMPANY_CODE_PATTERN = /^[A-Z0-9]+$/;

/**
 * Email is optional for company users — they sign in with a username. Blank
 * stays `''` here and is dropped from the request body by the API layer.
 */
const optionalEmailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .refine((value) => value === '' || z.email().safeParse(value).success, {
    error: 'Enter a valid email address.',
  });

/**
 * Creating a company user.
 *
 * No username field: the server generates it per role (staff01, staff02...)
 * and the screen shows it once the user exists. `role` mirrors the server's
 * `CompanyRole`, so SUPER_ADMIN is not expressible here.
 */
export const createMemberSchema = z.object({
  name: requiredString('Name', PERSON_NAME_MAX_LENGTH),
  role: companyRoleSchema,
  password: passwordSchema,
  email: optionalEmailSchema,
});

/** Setting a new password for an existing member. */
export const resetPasswordSchema = z.object({
  password: passwordSchema,
});

export const companyProfileSchema = z.object({
  name: requiredString('Company name', COMPANY_NAME_MAX_LENGTH),
});

/** Platform (SUPER_ADMIN): a company and its first administrator. */
export const createCompanySchema = z.object({
  name: requiredString('Company name', COMPANY_NAME_MAX_LENGTH),
  code: z
    .string({ error: 'Company code is required.' })
    .trim()
    .toUpperCase()
    .min(COMPANY_CODE_MIN_LENGTH, {
      error: `Company code must be at least ${COMPANY_CODE_MIN_LENGTH} characters.`,
    })
    .max(COMPANY_CODE_MAX_LENGTH, {
      error: `Company code must be ${COMPANY_CODE_MAX_LENGTH} characters or fewer.`,
    })
    .regex(COMPANY_CODE_PATTERN, { error: 'Use letters and numbers only, e.g. STEP.' }),
  adminName: requiredString('Admin name', PERSON_NAME_MAX_LENGTH),
  adminPassword: passwordSchema,
  adminEmail: optionalEmailSchema,
});

export type CreateMemberValues = z.infer<typeof createMemberSchema>;
export type ResetPasswordValues = z.infer<typeof resetPasswordSchema>;
export type CompanyProfileValues = z.infer<typeof companyProfileSchema>;
export type CreateCompanyValues = z.infer<typeof createCompanySchema>;
