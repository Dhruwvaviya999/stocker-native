/**
 * The catalog variant wire contract, asserted against literal server-shaped
 * payloads pushed through the REAL transport functions.
 *
 * Contract, as of the footwear variant rework:
 *   Variant              { ..., size?, color?, sizeType: 'BIG' | 'SMALL', ... }
 *   Barcode lookup       variant carries sizeType
 *   POST /products                    variants[]: { size, color, sizeType?, ... }
 *   POST /products/:id/variants       { size, color, sizeType?, ... }
 *   PATCH /products/:id/variants/:vid { any subset, incl. sizeType }
 *   GET /products?sizeType=BIG|SMALL
 *   409 VARIANT_ALREADY_EXISTS for a duplicate size + colour + size type
 *   POST /products/image-uploads      {} -> { uploadUrl, fileField, fields, storageKey }
 *   POST/PATCH /products              images[]: { url, width?, height?, storageKey? }
 *   503 IMAGE_UPLOAD_NOT_CONFIGURED when the server has no image storage
 *
 * Request bodies are asserted exactly: the API runs with
 * `forbidNonWhitelisted`, so a client-only field (a draft `id`, a list `key`)
 * leaking into a body is a 400 in production.
 */

jest.mock('@/lib/api', () => ({
  ...jest.requireActual<Record<string, unknown>>('@/lib/api'),
  apiGet: jest.fn(),
  apiPatch: jest.fn(),
  apiPost: jest.fn(),
}));

import { fetchInventory } from '@/features/inventory/api';
import { EMPTY_INVENTORY_FILTERS } from '@/features/inventory/types';
import { fetchVariantByBarcode } from '@/features/scanner/api';
import { ApiError, apiGet, apiPatch, apiPost, getUserMessage } from '@/lib/api';

import {
  addProductVariant,
  createProduct,
  fetchProduct,
  fetchProducts,
  requestImageUpload,
  toVariantBody,
  updateProduct,
  updateProductVariant,
} from './api';
import { EMPTY_PRODUCT_FILTERS } from './types';

const mockGet = apiGet as jest.MockedFunction<typeof apiGet>;
const mockPost = apiPost as jest.MockedFunction<typeof apiPost>;
const mockPatch = apiPatch as jest.MockedFunction<typeof apiPatch>;

function serverVariant(overrides: Record<string, unknown> = {}): unknown {
  return {
    id: 'v-1',
    sku: 'AIR-1024-9-BLACK',
    barcode: '8901234500017',
    size: '9',
    color: 'Black',
    sizeType: 'BIG',
    effectiveSellingPricePaise: 499900,
    effectivePurchasePricePaise: 300000,
    isActive: true,
    ...overrides,
  };
}

function serverProduct(variants: unknown[]): unknown {
  return {
    id: 'p-1',
    articleNo: 'AIR-1024',
    articleName: 'Nike Air Max 90',
    brand: { id: 'b-1', name: 'Nike', isActive: true },
    category: { id: 'c-1', name: 'Shoes', isActive: true },
    basePurchasePricePaise: 300000,
    baseSellingPricePaise: 499900,
    unit: 'PAIR',
    images: [],
    variants,
    isActive: true,
    createdAt: '2026-11-26T10:00:00.000Z',
    updatedAt: '2026-11-26T10:00:00.000Z',
  };
}

beforeEach(() => {
  jest.clearAllMocks();
});

describe('responses carry sizeType', () => {
  it('GET /products/:id parses BIG and SMALL variants', async () => {
    mockGet.mockResolvedValueOnce(
      serverProduct([
        serverVariant(),
        serverVariant({ id: 'v-2', sku: 'AIR-1024-9-BLACK-SMALL', barcode: undefined, sizeType: 'SMALL' }),
      ]),
    );

    const product = await fetchProduct('p-1');

    expect(product.variants.map((variant) => variant.sizeType)).toEqual(['BIG', 'SMALL']);
  });

  it('accepts a legacy variant without size or colour', async () => {
    mockGet.mockResolvedValueOnce(
      serverProduct([serverVariant({ size: undefined, color: undefined })]),
    );

    const product = await fetchProduct('p-1');

    expect(product.variants[0]?.size).toBeUndefined();
    expect(product.variants[0]?.sizeType).toBe('BIG');
  });

  it('rejects a variant without sizeType', async () => {
    mockGet.mockResolvedValueOnce(serverProduct([serverVariant({ sizeType: undefined })]));

    await expect(fetchProduct('p-1')).rejects.toThrow();
  });

  it('GET /products/barcode/:code carries sizeType on the variant', async () => {
    mockGet.mockResolvedValueOnce({
      variant: serverVariant({ sizeType: 'SMALL' }),
      product: {
        id: 'p-1',
        articleNo: 'AIR-1024',
        articleName: 'Nike Air Max 90',
        unit: 'PAIR',
        primaryImage: null,
        isActive: true,
      },
    });

    const lookup = await fetchVariantByBarcode('8901234500017');

    expect(lookup.variant.sizeType).toBe('SMALL');
  });
});

describe('request bodies', () => {
  it('POST /products/:id/variants sends size, colour and sizeType — and never a draft id', async () => {
    mockPost.mockResolvedValueOnce(serverProduct([serverVariant()]));

    await addProductVariant('p-1', {
      size: '9',
      color: 'Black',
      sizeType: 'SMALL',
      ...({ id: 'draft-id', key: 'k-1' } as Record<string, unknown>),
    });

    expect(mockPost).toHaveBeenCalledWith('/api/v1/products/p-1/variants', {
      size: '9',
      color: 'Black',
      sizeType: 'SMALL',
    });
  });

  it('PATCH /products/:id/variants/:vid sends only the known fields', async () => {
    mockPatch.mockResolvedValueOnce(serverProduct([serverVariant()]));

    await updateProductVariant('p-1', 'v-1', {
      size: '10',
      color: 'White',
      sizeType: 'BIG',
      sellingPriceOverridePaise: 520000,
      ...({ id: 'v-1' } as Record<string, unknown>),
    });

    expect(mockPatch).toHaveBeenCalledWith('/api/v1/products/p-1/variants/v-1', {
      size: '10',
      color: 'White',
      sizeType: 'BIG',
      sellingPriceOverridePaise: 520000,
    });
  });

  it('POST /products passes the variants through', async () => {
    mockPost.mockResolvedValueOnce(serverProduct([serverVariant()]));

    await createProduct({
      articleNo: 'AIR-1024',
      articleName: 'Nike Air Max 90',
      brand: 'b-1',
      category: 'c-1',
      basePurchasePricePaise: 300000,
      baseSellingPricePaise: 499900,
      unit: 'PAIR',
      variants: [toVariantBody({ size: '9', color: 'Black', sizeType: 'BIG' })],
    });

    const body = mockPost.mock.calls[0]?.[1] as { variants: unknown[] };
    expect(body.variants).toEqual([{ size: '9', color: 'Black', sizeType: 'BIG' }]);
  });

  it('GET /products sends the sizeType filter', async () => {
    mockGet.mockResolvedValueOnce({
      items: [],
      meta: { page: 1, limit: 20, total: 0, totalPages: 1, hasMore: false },
    });

    await fetchProducts({ ...EMPTY_PRODUCT_FILTERS, sizeType: 'SMALL', page: 1, limit: 20 });

    expect(mockGet.mock.calls[0]?.[0]).toContain('sizeType=SMALL');
  });

  it('GET /products omits sizeType when the filter is "All"', async () => {
    mockGet.mockResolvedValueOnce({
      items: [],
      meta: { page: 1, limit: 20, total: 0, totalPages: 1, hasMore: false },
    });

    await fetchProducts({ ...EMPTY_PRODUCT_FILTERS, page: 1, limit: 20 });

    expect(mockGet.mock.calls[0]?.[0]).not.toContain('sizeType');
  });
});

describe('inventory filter', () => {
  it('GET /inventory sends the sizeType filter', async () => {
    mockGet.mockResolvedValueOnce({
      items: [],
      meta: { page: 1, limit: 20, total: 0, totalPages: 1, hasMore: false },
    });

    await fetchInventory({ ...EMPTY_INVENTORY_FILTERS, sizeType: 'BIG', page: 1, limit: 20 });

    expect(mockGet.mock.calls[0]?.[0]).toContain('sizeType=BIG');
  });
});

describe('VARIANT_ALREADY_EXISTS', () => {
  it('has a friendly message', () => {
    const error = new ApiError('server wording', { code: 'VARIANT_ALREADY_EXISTS', status: 409 });

    expect(getUserMessage(error)).toBe(
      'This product already has a variant with that size, colour and size type.',
    );
  });
});

describe('product photos', () => {
  const TICKET = {
    uploadUrl: 'https://api.cloudinary.com/v1_1/step/image/upload',
    fileField: 'file',
    fields: {
      allowed_formats: 'jpg,png,webp',
      api_key: '111',
      public_id: 'stocker/c-1/products/abc',
      signature: 'sig',
      timestamp: '1764237600',
      transformation: 'c_limit,h_1600,w_1600',
    },
    storageKey: 'stocker/c-1/products/abc',
  };

  it('POST /products/image-uploads sends an empty body and parses the ticket', async () => {
    mockPost.mockResolvedValueOnce(TICKET);

    await expect(requestImageUpload()).resolves.toEqual(TICKET);
    expect(mockPost).toHaveBeenCalledWith('/api/v1/products/image-uploads', {});
  });

  it('rejects a ticket without a storage key', async () => {
    const { storageKey: _omitted, ...withoutKey } = TICKET;
    mockPost.mockResolvedValueOnce(withoutKey);

    await expect(requestImageUpload()).rejects.toThrow();
  });

  it('POST /products passes images through, storage key included', async () => {
    mockPost.mockResolvedValueOnce(serverProduct([]));
    const image = { url: 'https://res.cloudinary.com/step/a.jpg', width: 800, height: 800, storageKey: 'k' };

    await createProduct({
      articleNo: 'AIR-1024',
      articleName: 'Nike Air Max 90',
      brand: 'b-1',
      category: 'c-1',
      basePurchasePricePaise: 300000,
      baseSellingPricePaise: 499900,
      unit: 'PAIR',
      images: [image],
    });

    expect((mockPost.mock.calls[0]?.[1] as { images: unknown[] }).images).toEqual([image]);
  });

  it('PATCH /products/:id sends the images list as given', async () => {
    mockPatch.mockResolvedValueOnce(serverProduct([]));

    await updateProduct('p-1', { images: [] });

    expect(mockPatch).toHaveBeenCalledWith('/api/v1/products/p-1', { images: [] });
  });

  it('IMAGE_UPLOAD_NOT_CONFIGURED has a friendly message', () => {
    const error = new ApiError('server wording', {
      code: 'IMAGE_UPLOAD_NOT_CONFIGURED',
      status: 503,
    });

    expect(getUserMessage(error)).toBe("Photo upload isn't set up yet. Ask your administrator.");
  });
});
