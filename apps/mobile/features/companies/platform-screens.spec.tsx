/**
 * The platform (SUPER_ADMIN) side: the company list, creating a company with
 * its first admin, and how a platform admin with no company gets there.
 *
 * Real screens and stores; only the HTTP transport is mocked.
 */

import { fireEvent, screen, waitFor } from '@testing-library/react-native';

import PlatformCompaniesScreen from '@/app/(app)/platform-companies';
import SelectCompanyScreen from '@/app/(app)/select-company';
import { ApiError } from '@/lib/api';
import { useAuthStore } from '@/store/auth-store';
import { useCompanyStore } from '@/store/company-store';
import { renderWithProviders } from '@/test-utils';

import type { Company, CreatedCompany } from './types';

const mockPush = jest.fn();
const mockReplace = jest.fn();
const mockBack = jest.fn();

jest.mock('expo-router', () => ({
  useRouter: () => ({
    push: mockPush,
    replace: mockReplace,
    back: mockBack,
    canGoBack: () => true,
  }),
}));

jest.mock('@/features/auth/api', () => ({
  login: jest.fn(),
  platformLogin: jest.fn(),
  refreshSession: jest.fn(),
  logoutRequest: jest.fn(),
  fetchMe: jest.fn(),
}));

jest.mock('@/features/companies/api', () => ({
  fetchMyCompanies: jest.fn(),
  fetchCompany: jest.fn(),
  updateCompany: jest.fn(),
  fetchCompanyMembers: jest.fn(),
  createCompanyMember: jest.fn(),
  resetCompanyMemberPassword: jest.fn(),
  updateCompanyMember: jest.fn(),
  removeCompanyMember: jest.fn(),
  fetchAllCompanies: jest.fn(),
  createCompany: jest.fn(),
}));

const companyApi = jest.requireMock('@/features/companies/api') as {
  fetchAllCompanies: jest.Mock;
  createCompany: jest.Mock;
};

const STEP: Company = { id: 'c-step', name: 'Step Enterprise', code: 'STEP', isActive: true };
const OLD: Company = { id: 'c-old', name: 'Old Shoes', code: 'OLD', isActive: false };

function signedInAs(globalRole: 'SUPER_ADMIN' | 'MEMBER'): void {
  useAuthStore.setState({
    status: 'authenticated',
    user: { id: 'u-1', name: 'Platform Admin', email: null, globalRole, isActive: true },
  });
  useCompanyStore.setState({ companies: [], activeCompanyId: null, permissions: new Set() });
}

beforeEach(() => {
  mockPush.mockClear();
});

describe('SelectCompanyScreen for a platform admin', () => {
  it('routes a SUPER_ADMIN with no companies to company management', async () => {
    signedInAs('SUPER_ADMIN');

    await renderWithProviders(<SelectCompanyScreen />);

    expect(screen.queryByText('No companies yet')).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Manage companies' }));

    expect(mockPush).toHaveBeenCalledWith('/platform-companies');
  });
});

describe('PlatformCompaniesScreen', () => {
  it('refuses the screen to a non-platform account', async () => {
    signedInAs('MEMBER');

    await renderWithProviders(<PlatformCompaniesScreen />);

    expect(screen.getByText('Not available')).toBeOnTheScreen();
    expect(companyApi.fetchAllCompanies).not.toHaveBeenCalled();
  });

  it('lists every company with its code and status', async () => {
    signedInAs('SUPER_ADMIN');
    companyApi.fetchAllCompanies.mockResolvedValueOnce([STEP, OLD]);

    await renderWithProviders(<PlatformCompaniesScreen />);

    expect(await screen.findByText('Step Enterprise')).toBeOnTheScreen();
    expect(screen.getByText('STEP')).toBeOnTheScreen();
    expect(screen.getByText('Suspended')).toBeOnTheScreen();
  });

  it('creates a company with its first admin and shows admin01', async () => {
    signedInAs('SUPER_ADMIN');
    companyApi.fetchAllCompanies.mockResolvedValue([]);
    const created: CreatedCompany = {
      company: STEP,
      admin: {
        id: 'm-1',
        username: 'admin01',
        user: { id: 'u-2', name: 'Ravi Shah', email: null },
        role: 'ADMIN',
        isActive: true,
        createdAt: '2026-01-01T00:00:00.000Z',
      },
    };
    companyApi.createCompany.mockResolvedValueOnce(created);

    await renderWithProviders(<PlatformCompaniesScreen />);
    await screen.findByText('No companies yet');

    await fireEvent.press(screen.getByRole('button', { name: 'Create company' }));
    await fireEvent.changeText(screen.getByLabelText('Company name'), 'Step Enterprise');
    await fireEvent.changeText(screen.getByLabelText('Company code'), 'step');
    await fireEvent.changeText(screen.getByLabelText('Admin name'), 'Ravi Shah');
    await fireEvent.changeText(screen.getByLabelText('Admin password'), 'Password123');
    await fireEvent.press(screen.getByRole('button', { name: 'Create' }));

    await waitFor(() => {
      expect(companyApi.createCompany.mock.calls[0]?.[0]).toEqual({
        name: 'Step Enterprise',
        code: 'STEP',
        admin: { name: 'Ravi Shah', password: 'Password123', email: '' },
      });
    });
    expect(await screen.findByText('admin01')).toBeOnTheScreen();
  });

  it('rejects a company code with symbols before calling the API', async () => {
    signedInAs('SUPER_ADMIN');
    companyApi.fetchAllCompanies.mockResolvedValue([]);

    await renderWithProviders(<PlatformCompaniesScreen />);
    await screen.findByText('No companies yet');

    await fireEvent.press(screen.getByRole('button', { name: 'Create company' }));
    await fireEvent.changeText(screen.getByLabelText('Company name'), 'Step Enterprise');
    await fireEvent.changeText(screen.getByLabelText('Company code'), 'ST-EP');
    await fireEvent.changeText(screen.getByLabelText('Admin name'), 'Ravi Shah');
    await fireEvent.changeText(screen.getByLabelText('Admin password'), 'Password123');
    await fireEvent.press(screen.getByRole('button', { name: 'Create' }));

    expect(await screen.findByText('Use letters and numbers only, e.g. STEP.')).toBeOnTheScreen();
    expect(companyApi.createCompany).not.toHaveBeenCalled();
  });

  it('shows a taken company code as a readable message', async () => {
    signedInAs('SUPER_ADMIN');
    companyApi.fetchAllCompanies.mockResolvedValue([STEP]);
    companyApi.createCompany.mockRejectedValueOnce(
      new ApiError('taken', { code: 'COMPANY_CODE_EXISTS', status: 409 }),
    );

    await renderWithProviders(<PlatformCompaniesScreen />);
    await screen.findByText('Step Enterprise');

    await fireEvent.press(screen.getByRole('button', { name: 'Create company' }));
    await fireEvent.changeText(screen.getByLabelText('Company name'), 'Step Again');
    await fireEvent.changeText(screen.getByLabelText('Company code'), 'STEP');
    await fireEvent.changeText(screen.getByLabelText('Admin name'), 'Ravi Shah');
    await fireEvent.changeText(screen.getByLabelText('Admin password'), 'Password123');
    await fireEvent.press(screen.getByRole('button', { name: 'Create' }));

    expect(await screen.findByText('That company code is already taken.')).toBeOnTheScreen();
  });
});
