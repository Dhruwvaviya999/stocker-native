/** Public surface of the companies slice. */

export {
  addCompanyMember,
  fetchCompany,
  fetchCompanyMembers,
  fetchMyCompanies,
  removeCompanyMember,
  updateCompany,
  updateCompanyMember,
  type AddMemberInput,
  type UpdateMemberInput,
} from './api';

export { RolePicker, type RolePickerProps } from './role-picker';

export {
  addMemberSchema,
  companyProfileSchema,
  type AddMemberValues,
  type CompanyProfileValues,
} from './schemas';

export {
  ASSIGNABLE_COMPANY_ROLES,
  COMPANY_ROLE_DESCRIPTION,
  COMPANY_ROLE_LABEL,
  companyMemberSchema,
  companyMembershipSchema,
  companyRoleSchema,
  companySchema,
  type Company,
  type CompanyMember,
  type CompanyMembership,
  type CompanyRole,
} from './types';

export {
  useAddCompanyMember,
  useCompanyMembers,
  useRemoveCompanyMember,
  useSelectCompany,
  useUpdateCompany,
  useUpdateCompanyMember,
  type CompanyMutationResult,
  type UpdateMemberVariables,
} from './use-companies';
