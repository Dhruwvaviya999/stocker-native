/**
 * The platform (SUPER_ADMIN) side: the company list, creating a company with
 * its first admin, how a platform admin with no company gets there, and
 * setting a new password for a member of any company.
 *
 * Real screens and stores; only the HTTP transport is mocked.
 */

import { fireEvent, screen, waitFor, within } from '@testing-library/react-native';

import PlatformCompaniesScreen from '@/app/(app)/platform-companies';
import PlatformCompanyScreen from '@/app/(app)/platform-companies/[id]';
import SelectCompanyScreen from '@/app/(app)/select-company';
import { ApiError } from '@/lib/api';
import { useAuthStore } from '@/store/auth-store';
import { useCompanyStore } from '@/store/company-store';
import { renderWithProviders } from '@/test-utils';

import type { Company, CompanyMember, CreatedCompany } from './types';

const mockPush = jest.fn();
const mockReplace = jest.fn();
const mockBack = jest.fn();
let mockParams: Record<string, string> = {};
/** False for a screen opened straight from a link, with nothing behind it. */
let mockCanGoBack = true;

jest.mock('expo-router', () => ({
  useRouter: () => ({
    push: mockPush,
    replace: mockReplace,
    back: mockBack,
    canGoBack: () => mockCanGoBack,
  }),
  useLocalSearchParams: () => mockParams,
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
  fetchCompanyMembers: jest.Mock;
  resetCompanyMemberPassword: jest.Mock;
};

const STEP: Company = { id: 'c-step', name: 'Step Enterprise', code: 'STEP', isActive: true };
const OLD: Company = { id: 'c-old', name: 'Old Shoes', code: 'OLD', isActive: false };

const RAVI: CompanyMember = {
  id: 'm-1',
  username: 'admin01',
  user: { id: 'u-2', name: 'Ravi Shah', email: null },
  role: 'ADMIN',
  isActive: true,
  createdAt: '2026-01-01T00:00:00.000Z',
};
const ASHA: CompanyMember = {
  id: 'm-2',
  username: 'staff01',
  user: { id: 'u-3', name: 'Asha Rao', email: 'asha@step.example' },
  role: 'STAFF',
  isActive: false,
  createdAt: '2026-01-02T00:00:00.000Z',
};

function signedInAs(globalRole: 'SUPER_ADMIN' | 'MEMBER'): void {
  useAuthStore.setState({
    status: 'authenticated',
    user: { id: 'u-1', name: 'Platform Admin', email: null, globalRole, isActive: true },
  });
  useCompanyStore.setState({ companies: [], activeCompanyId: null, permissions: new Set() });
}

beforeEach(() => {
  mockPush.mockClear();
  mockParams = {};
  mockCanGoBack = true;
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

  it('opens a company from its row', async () => {
    signedInAs('SUPER_ADMIN');
    companyApi.fetchAllCompanies.mockResolvedValueOnce([STEP, OLD]);

    await renderWithProviders(<PlatformCompaniesScreen />);
    await fireEvent.press(
      await screen.findByRole('button', { name: 'Step Enterprise, code STEP' }),
    );

    expect(mockPush).toHaveBeenCalledWith({
      pathname: '/platform-companies/[id]',
      params: { id: 'c-step' },
    });
  });

  it('leaves for the start when opened from a link, with nothing to go back to', async () => {
    // Also where the company screen's own fallback lands, so this back must
    // lead somewhere: '/' sends a platform admin on to the company selector.
    signedInAs('SUPER_ADMIN');
    mockCanGoBack = false;
    companyApi.fetchAllCompanies.mockResolvedValueOnce([STEP]);

    await renderWithProviders(<PlatformCompaniesScreen />);
    await screen.findByText('Step Enterprise');
    await fireEvent.press(screen.getByLabelText('Go back'));

    expect(mockBack).not.toHaveBeenCalled();
    expect(mockReplace).toHaveBeenCalledWith('/');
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

describe('PlatformCompanyScreen', () => {
  /** A platform admin on one company's page, the list holding both companies. */
  function openedOn(company: Company): void {
    signedInAs('SUPER_ADMIN');
    mockParams = { id: company.id };
    companyApi.fetchAllCompanies.mockResolvedValue([STEP, OLD]);
  }

  /** Opens a member and submits a new password for them. */
  async function setPassword(name: string, password: string): Promise<void> {
    await fireEvent.press(await screen.findByLabelText(name));
    await fireEvent.changeText(screen.getByLabelText('New password'), password);
    await fireEvent.press(screen.getByRole('button', { name: 'Set password' }));
  }

  it('refuses the screen to a non-platform account', async () => {
    signedInAs('MEMBER');
    mockParams = { id: 'c-step' };

    await renderWithProviders(<PlatformCompanyScreen />);

    expect(screen.getByText('Not available')).toBeOnTheScreen();
    expect(companyApi.fetchAllCompanies).not.toHaveBeenCalled();
    expect(companyApi.fetchCompanyMembers).not.toHaveBeenCalled();
  });

  it('lists the members of the company with their roles', async () => {
    openedOn(STEP);
    companyApi.fetchCompanyMembers.mockResolvedValue([RAVI, ASHA]);

    await renderWithProviders(<PlatformCompanyScreen />);

    expect(await screen.findByText('Ravi Shah')).toBeOnTheScreen();
    expect(screen.getByText('Step Enterprise')).toBeOnTheScreen();
    expect(screen.getByText('STEP')).toBeOnTheScreen();
    expect(screen.getByText('Asha Rao')).toBeOnTheScreen();
    expect(screen.getByText('staff01 · asha@step.example')).toBeOnTheScreen();
    expect(screen.getByText('Admin')).toBeOnTheScreen();
    expect(screen.getByText('Staff')).toBeOnTheScreen();
    expect(screen.getByText('Deactivated')).toBeOnTheScreen();
    expect(companyApi.fetchCompanyMembers).toHaveBeenCalledWith('c-step', expect.anything());
  });

  it("sets a member's password and shows how they sign in", async () => {
    openedOn(STEP);
    companyApi.fetchCompanyMembers.mockResolvedValue([RAVI, ASHA]);
    companyApi.resetCompanyMemberPassword.mockResolvedValueOnce(undefined);

    await renderWithProviders(<PlatformCompanyScreen />);
    await fireEvent.press(await screen.findByLabelText('Ravi Shah'));

    // A password and nothing else: the company's own admins run the company.
    expect(screen.getByText(/signed out on every device/)).toBeOnTheScreen();
    expect(screen.queryAllByRole('radio')).toHaveLength(0);
    expect(screen.queryByRole('button', { name: 'Save role' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Deactivate' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Remove from company' })).toBeNull();

    await fireEvent.changeText(screen.getByLabelText('New password'), 'NewPassword1');
    await fireEvent.press(screen.getByRole('button', { name: 'Set password' }));

    await waitFor(() => {
      expect(companyApi.resetCompanyMemberPassword).toHaveBeenCalledWith(
        'c-step',
        'm-1',
        'NewPassword1',
      );
    });

    // What the platform admin passes on, together with the password they typed.
    const notice = await screen.findByLabelText(
      'Ravi Shah signs in with company code STEP and username admin01',
    );
    expect(within(notice).getByText('STEP')).toBeOnTheScreen();
    expect(within(notice).getByText('admin01')).toBeOnTheScreen();
    expect(screen.getByText(/Share the new password with Ravi Shah/)).toBeOnTheScreen();
    expect(screen.queryByLabelText('New password')).toBeNull();

    // Closing starts the next member afresh: no notice, an empty form.
    await fireEvent.press(screen.getByRole('button', { name: 'Done' }));
    await fireEvent.press(screen.getByLabelText('Ravi Shah'));
    expect(screen.queryByLabelText(/signs in with company code/)).toBeNull();
    expect(screen.getByLabelText('New password').props.value).toBe('');
  });

  it('applies the password policy before sending anything', async () => {
    openedOn(STEP);
    companyApi.fetchCompanyMembers.mockResolvedValue([RAVI]);

    await renderWithProviders(<PlatformCompanyScreen />);
    await setPassword('Ravi Shah', 'short');

    expect(await screen.findByText('Password must be at least 8 characters.')).toBeOnTheScreen();
    expect(companyApi.resetCompanyMemberPassword).not.toHaveBeenCalled();
  });

  it('shows the server refusal, and forgets it once the dialog is closed', async () => {
    openedOn(STEP);
    companyApi.fetchCompanyMembers.mockResolvedValue([RAVI]);
    companyApi.resetCompanyMemberPassword.mockRejectedValueOnce(
      new ApiError('nope', { code: 'PERMISSION_DENIED', status: 403 }),
    );

    await renderWithProviders(<PlatformCompanyScreen />);
    await setPassword('Ravi Shah', 'NewPassword1');

    expect(await screen.findByText("You don't have permission to do that.")).toBeOnTheScreen();
    // Still on the form, so it can be tried again.
    expect(screen.getByLabelText('New password')).toBeOnTheScreen();

    await fireEvent.press(screen.getByRole('button', { name: 'Cancel' }));
    await fireEvent.press(screen.getByLabelText('Ravi Shah'));
    expect(screen.queryByText("You don't have permission to do that.")).toBeNull();
    expect(screen.getByLabelText('New password').props.value).toBe('');
  });

  it('explains a suspended company instead of asking for its members', async () => {
    openedOn(OLD);

    await renderWithProviders(<PlatformCompanyScreen />);

    expect(await screen.findByText('Company suspended')).toBeOnTheScreen();
    expect(screen.getByText('Old Shoes')).toBeOnTheScreen();
    // The server refuses a suspended company to everyone; asking would only fail.
    expect(companyApi.fetchCompanyMembers).not.toHaveBeenCalled();
  });

  it('reports a failure to load the members, with the reason', async () => {
    openedOn(STEP);
    companyApi.fetchCompanyMembers.mockRejectedValueOnce(
      new ApiError('inactive', { code: 'COMPANY_INACTIVE', status: 403 }),
    );

    await renderWithProviders(<PlatformCompanyScreen />);

    expect(await screen.findByText("Couldn't load members")).toBeOnTheScreen();
    expect(screen.getByText('That company is no longer active.')).toBeOnTheScreen();
  });

  it('says so when the company is not on the platform list', async () => {
    signedInAs('SUPER_ADMIN');
    mockParams = { id: 'c-unknown' };
    companyApi.fetchAllCompanies.mockResolvedValue([STEP, OLD]);

    await renderWithProviders(<PlatformCompanyScreen />);

    expect(await screen.findByText('Company not found')).toBeOnTheScreen();
    expect(companyApi.fetchCompanyMembers).not.toHaveBeenCalled();
  });

  it('goes to the company list when opened from a link, with nothing to go back to', async () => {
    openedOn(STEP);
    mockCanGoBack = false;
    companyApi.fetchCompanyMembers.mockResolvedValue([RAVI]);

    await renderWithProviders(<PlatformCompanyScreen />);
    await screen.findByText('Ravi Shah');
    await fireEvent.press(screen.getByLabelText('Go back'));

    expect(mockBack).not.toHaveBeenCalled();
    expect(mockReplace).toHaveBeenCalledWith('/platform-companies');
  });
});
