/**
 * The company selector and the member editor (sections 24, 25, 26).
 *
 * The real screens are rendered with the real design system and the real
 * stores; only the HTTP transport is mocked. So a pass here means the flow a
 * user walks actually works, not that a stub does.
 */

import { fireEvent, screen, waitFor } from '@testing-library/react-native';

import CompanyMembersScreen from '@/app/(app)/company-members';
import SelectCompanyScreen from '@/app/(app)/select-company';
import { ApiError } from '@/lib/api';
import { useAuthStore } from '@/store/auth-store';
import { useCompanyStore } from '@/store/company-store';
import { renderWithProviders } from '@/test-utils';

import type { CompanyMember, CompanyMembership } from './types';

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
  register: jest.fn(),
  refreshSession: jest.fn(),
  logoutRequest: jest.fn(),
  fetchMe: jest.fn(),
}));

jest.mock('@/features/companies/api', () => ({
  fetchMyCompanies: jest.fn(),
  fetchCompany: jest.fn(),
  updateCompany: jest.fn(),
  fetchCompanyMembers: jest.fn(),
  addCompanyMember: jest.fn(),
  updateCompanyMember: jest.fn(),
  removeCompanyMember: jest.fn(),
}));

const authApi = jest.requireMock('@/features/auth/api') as { fetchMe: jest.Mock };
const companyApi = jest.requireMock('@/features/companies/api') as {
  fetchCompanyMembers: jest.Mock;
  addCompanyMember: jest.Mock;
  updateCompanyMember: jest.Mock;
  removeCompanyMember: jest.Mock;
};

function membership(
  id: string,
  name: string,
  role: 'ADMIN' | 'MANAGER' | 'STAFF',
): CompanyMembership {
  return {
    company: { id, name, slug: name.toLowerCase().replace(/\s+/g, '-'), isActive: true },
    membershipId: `m-${id}`,
    role,
    isActive: true,
  };
}

const ALPHA = membership('company-a', 'Alpha Trading', 'ADMIN');
const BETA = membership('company-b', 'Beta Supplies', 'STAFF');

function member(id: string, name: string, role: 'ADMIN' | 'MANAGER' | 'STAFF'): CompanyMember {
  return {
    id,
    user: { id: `u-${id}`, name, email: `${name.toLowerCase().replace(/\s+/g, '.')}@example.com` },
    role,
    isActive: true,
    createdAt: '2026-01-01T00:00:00.000Z',
  };
}

function signedIn(
  companies: CompanyMembership[],
  activeCompanyId: string | null,
  permissions: readonly string[] = [],
): void {
  useAuthStore.setState({
    status: 'authenticated',
    user: {
      id: 'user-1',
      name: 'Ada Lovelace',
      email: 'ada@example.com',
      globalRole: 'MEMBER',
      isActive: true,
    },
  });
  useCompanyStore.setState({ companies, activeCompanyId, permissions: new Set(permissions) });
}

beforeEach(() => {
  mockPush.mockClear();
  mockReplace.mockClear();
  mockBack.mockClear();
  useCompanyStore.setState({
    companies: [],
    activeCompanyId: null,
    permissions: new Set<string>(),
  });
});

describe('SelectCompanyScreen', () => {
  it('lists every company the user may enter, with their role in each', async () => {
    signedIn([ALPHA, BETA], null);

    await renderWithProviders(<SelectCompanyScreen />);

    expect(screen.getByText('Alpha Trading')).toBeOnTheScreen();
    expect(screen.getByText('Beta Supplies')).toBeOnTheScreen();
    // Different authority in each — the thing a single companyId could not say.
    expect(screen.getByText('Admin')).toBeOnTheScreen();
    expect(screen.getByText('Staff')).toBeOnTheScreen();
  });

  it('selects a company and enters the app', async () => {
    signedIn([ALPHA, BETA], null);
    authApi.fetchMe.mockResolvedValueOnce({
      user: useAuthStore.getState().user,
      companies: [ALPHA, BETA],
      activeCompany: BETA,
      permissions: ['company:read'],
    });

    await renderWithProviders(<SelectCompanyScreen />);
    await fireEvent.press(screen.getByLabelText('Beta Supplies'));

    await waitFor(() => {
      expect(useCompanyStore.getState().activeCompanyId).toBe('company-b');
    });

    // `replace`, so the picker does not sit under the app in the back stack.
    expect(mockReplace).toHaveBeenCalledWith('/');
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('shows an empty state when the account belongs to no company', async () => {
    signedIn([], null);

    await renderWithProviders(<SelectCompanyScreen />);

    expect(screen.getByText('No companies yet')).toBeOnTheScreen();
    // The only useful action from a dead end.
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeOnTheScreen();
  });

  it('surfaces a failure to enter a company and stays on the picker', async () => {
    signedIn([ALPHA, BETA], null);
    authApi.fetchMe.mockRejectedValueOnce(
      new ApiError('You do not have access to this company.', {
        code: 'FORBIDDEN',
        status: 403,
      }),
    );

    await renderWithProviders(<SelectCompanyScreen />);
    await fireEvent.press(screen.getByLabelText('Beta Supplies'));

    await waitFor(() => {
      expect(useCompanyStore.getState().activeCompanyId).toBeNull();
    });
    // Stays on the picker with the failure shown, rather than navigating into
    // a company the user is not in and being bounced back by the route guard.
    expect(mockReplace).not.toHaveBeenCalled();
    expect(
      await screen.findByText(/permission to do that/),
    ).toBeOnTheScreen();
  });

  it('marks the currently active company', async () => {
    signedIn([ALPHA, BETA], 'company-a');

    await renderWithProviders(<SelectCompanyScreen />);

    expect(screen.getByLabelText('Alpha Trading').props.accessibilityState.selected).toBe(true);
    expect(screen.getByLabelText('Beta Supplies').props.accessibilityState.selected).toBe(false);
  });
});

describe('CompanyMembersScreen', () => {
  const MANAGE = ['company:read', 'company:manage_users'];

  it('refuses the screen to someone without the permission', async () => {
    signedIn([ALPHA], 'company-a', ['company:read']);

    await renderWithProviders(<CompanyMembersScreen />);

    expect(screen.getByText('Not available')).toBeOnTheScreen();
    // And it does not even ask the server for data it cannot have.
    expect(companyApi.fetchCompanyMembers).not.toHaveBeenCalled();
  });

  it('lists the members of the active company', async () => {
    signedIn([ALPHA], 'company-a', MANAGE);
    companyApi.fetchCompanyMembers.mockResolvedValueOnce([
      member('m1', 'Ada Lovelace', 'ADMIN'),
      member('m2', 'Grace Hopper', 'STAFF'),
    ]);

    await renderWithProviders(<CompanyMembersScreen />);

    expect(await screen.findByText('Ada Lovelace')).toBeOnTheScreen();
    expect(screen.getByText('Grace Hopper')).toBeOnTheScreen();
    expect(companyApi.fetchCompanyMembers).toHaveBeenCalledWith('company-a', expect.anything());
  });

  it('adds a member at a chosen role', async () => {
    signedIn([ALPHA], 'company-a', MANAGE);
    companyApi.fetchCompanyMembers.mockResolvedValue([member('m1', 'Ada Lovelace', 'ADMIN')]);
    companyApi.addCompanyMember.mockResolvedValueOnce(member('m2', 'Grace Hopper', 'MANAGER'));

    await renderWithProviders(<CompanyMembersScreen />);
    await screen.findByText('Ada Lovelace');

    await fireEvent.press(screen.getByRole('button', { name: 'Add member' }));
    await fireEvent.changeText(screen.getByLabelText('Email'), 'grace@example.com');
    await fireEvent.press(screen.getByRole('radio', { name: 'Manager' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Add' }));

    await waitFor(() => {
      expect(companyApi.addCompanyMember).toHaveBeenCalledWith('company-a', {
        email: 'grace@example.com',
        role: 'MANAGER',
      });
    });
  });

  it('never offers SUPER_ADMIN as a company role', async () => {
    signedIn([ALPHA], 'company-a', MANAGE);
    companyApi.fetchCompanyMembers.mockResolvedValue([member('m1', 'Ada Lovelace', 'ADMIN')]);

    await renderWithProviders(<CompanyMembersScreen />);
    await screen.findByText('Ada Lovelace');
    await fireEvent.press(screen.getByRole('button', { name: 'Add member' }));

    expect(screen.getByRole('radio', { name: 'Admin' })).toBeOnTheScreen();
    expect(screen.getByRole('radio', { name: 'Manager' })).toBeOnTheScreen();
    expect(screen.getByRole('radio', { name: 'Staff' })).toBeOnTheScreen();
    // A platform role is not a company role and must not be assignable here.
    expect(screen.queryByRole('radio', { name: 'Super admin' })).toBeNull();
    expect(screen.queryByText('SUPER_ADMIN')).toBeNull();
  });

  it('shows the server refusal when adding somebody fails', async () => {
    signedIn([ALPHA], 'company-a', MANAGE);
    companyApi.fetchCompanyMembers.mockResolvedValue([member('m1', 'Ada Lovelace', 'ADMIN')]);
    companyApi.addCompanyMember.mockRejectedValueOnce(
      new ApiError('That person is already a member.', { code: 'CONFLICT', status: 409 }),
    );

    await renderWithProviders(<CompanyMembersScreen />);
    await screen.findByText('Ada Lovelace');

    await fireEvent.press(screen.getByRole('button', { name: 'Add member' }));
    await fireEvent.changeText(screen.getByLabelText('Email'), 'grace@example.com');
    await fireEvent.press(screen.getByRole('button', { name: 'Add' }));

    expect(
      await screen.findByText('That change conflicts with existing data. Refresh and try again.'),
    ).toBeOnTheScreen();
  });

  it('changes a member role', async () => {
    signedIn([ALPHA], 'company-a', MANAGE);
    companyApi.fetchCompanyMembers.mockResolvedValue([
      member('m1', 'Ada Lovelace', 'ADMIN'),
      member('m2', 'Grace Hopper', 'STAFF'),
    ]);
    companyApi.updateCompanyMember.mockResolvedValueOnce(member('m2', 'Grace Hopper', 'MANAGER'));

    await renderWithProviders(<CompanyMembersScreen />);
    await fireEvent.press(await screen.findByLabelText('Grace Hopper'));
    await fireEvent.press(screen.getByRole('radio', { name: 'Manager' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Save role' }));

    await waitFor(() => {
      expect(companyApi.updateCompanyMember).toHaveBeenCalledWith('company-a', 'm2', {
        role: 'MANAGER',
      });
    });
  });

  it('revokes and removes a member', async () => {
    signedIn([ALPHA], 'company-a', MANAGE);
    companyApi.fetchCompanyMembers.mockResolvedValue([
      member('m1', 'Ada Lovelace', 'ADMIN'),
      member('m2', 'Grace Hopper', 'STAFF'),
    ]);
    companyApi.updateCompanyMember.mockResolvedValueOnce({
      ...member('m2', 'Grace Hopper', 'STAFF'),
      isActive: false,
    });

    await renderWithProviders(<CompanyMembersScreen />);
    await fireEvent.press(await screen.findByLabelText('Grace Hopper'));
    await fireEvent.press(screen.getByRole('button', { name: 'Revoke access' }));

    await waitFor(() => {
      expect(companyApi.updateCompanyMember).toHaveBeenCalledWith('company-a', 'm2', {
        isActive: false,
      });
    });

    /*
     * Revoking access is reversible and goes straight through above. REMOVING
     * takes access away immediately and cannot be undone by the same button, so
     * it asks first — and the dialog says what survives.
     */
    companyApi.removeCompanyMember.mockResolvedValueOnce(undefined);
    await fireEvent.press(await screen.findByLabelText('Grace Hopper'));
    await fireEvent.press(screen.getByRole('button', { name: 'Remove from company' }));

    expect(await screen.findByText('Remove from company?')).toBeTruthy();
    expect(screen.getByText(/stays in the audit trail/)).toBeTruthy();
    expect(companyApi.removeCompanyMember).not.toHaveBeenCalled();

    await fireEvent.press(screen.getByLabelText('Remove'));

    await waitFor(() => {
      expect(companyApi.removeCompanyMember).toHaveBeenCalledWith('company-a', 'm2');
    });
  });

  it('reports a load failure instead of an empty list', async () => {
    signedIn([ALPHA], 'company-a', MANAGE);
    companyApi.fetchCompanyMembers.mockRejectedValue(
      new ApiError('nope', { code: 'INTERNAL_SERVER_ERROR', status: 500 }),
    );

    await renderWithProviders(<CompanyMembersScreen />);

    expect(await screen.findByText("Couldn't load members")).toBeOnTheScreen();
  });
});
