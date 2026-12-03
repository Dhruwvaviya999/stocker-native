/** Public surface of the companies slice. */

export {
  createCompany,
  createCompanyMember,
  fetchAllCompanies,
  fetchCompany,
  fetchCompanyMembers,
  fetchMyCompanies,
  removeCompanyMember,
  resetCompanyMemberPassword,
  updateCompany,
  updateCompanyMember,
  type CreateCompanyInput,
  type CreateMemberInput,
  type UpdateMemberInput,
} from './api';

export { CredentialNotice, type CredentialNoticeProps } from './credential-notice';
export { MemberRow, type MemberRowProps } from './member-row';
export { RolePicker, type RolePickerProps } from './role-picker';

export {
  companyProfileSchema,
  createCompanySchema,
  createMemberSchema,
  resetPasswordSchema,
  type CompanyProfileValues,
  type CreateCompanyValues,
  type CreateMemberValues,
  type ResetPasswordValues,
} from './schemas';

export {
  ASSIGNABLE_COMPANY_ROLES,
  COMPANY_ROLE_DESCRIPTION,
  COMPANY_ROLE_LABEL,
  companyMemberSchema,
  companyMembershipSchema,
  companyRoleSchema,
  companySchema,
  createdCompanySchema,
  type Company,
  type CompanyMember,
  type CompanyMembership,
  type CompanyRole,
  type CreatedCompany,
} from './types';

export {
  useCompanyMembers,
  useCreateCompany,
  useCreateCompanyMember,
  usePlatformCompanies,
  usePlatformCompanyMembers,
  usePlatformResetMemberPassword,
  useRemoveCompanyMember,
  useResetMemberPassword,
  useSelectCompany,
  useUpdateCompany,
  useUpdateCompanyMember,
  type CompanyMutationResult,
  type ResetMemberPasswordVariables,
  type UpdateMemberVariables,
} from './use-companies';
