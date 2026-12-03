/**
 * What the purchase order screen confirms with a toast, and when.
 *
 * Rendered under a real `ToastProvider` (`withToast`), as the app root has one,
 * so these specs see the confirmation the user sees. As in
 * `purchasing-screens.spec.tsx`, only the HTTP transport is mocked.
 */

import { fireEvent, screen } from '@testing-library/react-native';

import PurchaseDetailScreen from '@/app/(app)/purchases/[id]';
import { ApiError } from '@/lib/api';
import { useAuthStore } from '@/store/auth-store';
import { useCompanyStore } from '@/store/company-store';
import { renderWithProviders } from '@/test-utils';

import type { PurchaseOrderDetail } from './types';

let mockParams: Record<string, string> = {};

jest.mock('expo-router', () => ({
  useRouter: () => ({
    push: jest.fn(),
    replace: jest.fn(),
    back: jest.fn(),
    canGoBack: () => true,
  }),
  useLocalSearchParams: () => mockParams,
}));

jest.mock('@/features/purchasing/api', () => ({
  fetchSuppliers: jest.fn(),
  fetchSupplier: jest.fn(),
  createSupplier: jest.fn(),
  updateSupplier: jest.fn(),
  setSupplierStatus: jest.fn(),
  deactivateSupplier: jest.fn(),
  fetchPurchaseOrders: jest.fn(),
  fetchPurchaseOrder: jest.fn(),
  fetchReceipts: jest.fn(),
  fetchPurchaseReturns: jest.fn(),
  createPurchaseOrder: jest.fn(),
  updatePurchaseOrder: jest.fn(),
  submitPurchaseOrder: jest.fn(),
  cancelPurchaseOrder: jest.fn(),
  receivePurchaseOrder: jest.fn(),
  returnPurchaseOrder: jest.fn(),
}));

const api = jest.requireMock('@/features/purchasing/api') as Record<
  'fetchPurchaseOrder' | 'fetchReceipts' | 'fetchPurchaseReturns' | 'submitPurchaseOrder',
  jest.Mock
> &
  Record<string, jest.Mock>;

const PO_NUMBER = 'PO-2026-000124';

function order(overrides: Partial<PurchaseOrderDetail> = {}): PurchaseOrderDetail {
  return {
    id: 'po-1',
    purchaseOrderNumber: PO_NUMBER,
    supplier: { id: 'sup-1', name: 'ABC Footwear', isActive: true },
    status: 'DRAFT',
    orderDate: '2026-08-24T00:00:00.000Z',
    itemCount: 1,
    totalOrderedQuantity: 100,
    totalReceivedQuantity: 0,
    totalReturnedQuantity: 0,
    subtotalPaise: 32_000_000,
    createdAt: '2026-08-24T00:00:00.000Z',
    updatedAt: '2026-08-24T00:00:00.000Z',
    items: [
      {
        id: 'line-1',
        variant: {
          variantId: 'var-1',
          productId: 'prod-1',
          articleNo: 'AIR-1024',
          articleName: 'Nike Air Max',
          sku: 'AIR-1024-9-BLACK',
          sizeType: 'BIG',
          size: '9',
          color: 'Black',
        },
        orderedQuantity: 100,
        receivedQuantity: 0,
        remainingQuantity: 100,
        returnedQuantity: 0,
        returnableQuantity: 0,
        unitPurchasePricePaise: 320000,
        lineTotalPaise: 32_000_000,
      },
    ],
    ...overrides,
  };
}

function emptyPage() {
  return { items: [], meta: { page: 1, limit: 20, total: 0, totalPages: 1, hasMore: false } };
}

beforeEach(() => {
  mockParams = { id: 'po-1' };
  for (const mock of Object.values(api)) {
    mock.mockReset();
  }
  api.fetchPurchaseOrder.mockResolvedValue(order());
  api.fetchReceipts.mockResolvedValue(emptyPage());
  api.fetchPurchaseReturns.mockResolvedValue(emptyPage());

  useAuthStore.setState({
    status: 'authenticated',
    user: {
      id: 'user-1',
      name: 'Dhruw',
      email: 'dhruw@example.com',
      globalRole: 'MEMBER',
      isActive: true,
    },
  });
  useCompanyStore.setState({
    companies: [
      {
        company: { id: 'company-a', name: 'Alpha', code: 'ALPHA', isActive: true },
        username: 'manager01',
        membershipId: 'm-1',
        role: 'MANAGER',
        isActive: true,
      },
    ],
    activeCompanyId: 'company-a',
    permissions: new Set(['purchase:read', 'purchase:history', 'purchase:submit']),
  });
});

describe('PurchaseDetailScreen toasts', () => {
  it('confirms a submitted draft as submitted, with its order number', async () => {
    api.submitPurchaseOrder.mockResolvedValue(order({ status: 'PENDING' }));

    await renderWithProviders(<PurchaseDetailScreen />, { withToast: true });
    await fireEvent.press(await screen.findByLabelText('Submit to supplier'));

    // Read as the message, then the number. Submitting only places the order (it
    // goes PENDING) and sends nothing to the supplier: "submitted", not "sent".
    expect(await screen.findByLabelText(`Order submitted. ${PO_NUMBER}`)).toBeTruthy();
    expect(screen.getByText('Order submitted')).toBeTruthy();
  });

  it('shows the refusal, and no confirmation, when the server refuses', async () => {
    api.submitPurchaseOrder.mockRejectedValue(
      new ApiError('A purchase order that is cancelled cannot be submitted.', {
        code: 'PURCHASE_ORDER_INVALID_STATUS',
        status: 409,
      }),
    );

    await renderWithProviders(<PurchaseDetailScreen />, { withToast: true });
    await fireEvent.press(await screen.findByLabelText('Submit to supplier'));

    expect(
      await screen.findByText('A purchase order that is cancelled cannot be submitted.'),
    ).toBeTruthy();
    expect(screen.queryByText('Order submitted')).toBeNull();
  });
});
