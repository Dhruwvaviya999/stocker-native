import { ConfigService } from '@nestjs/config';
import { Types } from 'mongoose';

import { AppException, ErrorCode } from '@/common';
import type { MediaConfig } from '@/config';
import { configuration, validateEnv } from '@/config';
import type { CompanyContext } from '@/modules/authz/authz.types';

import {
  PRODUCT_IMAGE_FORMATS,
  PRODUCT_IMAGE_INCOMING_TRANSFORMATION,
  ProductImageUploadService,
  productImageStorageKey,
  signCloudinaryParams,
} from './product-image-upload.service';

const COMPANY_ID = new Types.ObjectId().toHexString();
const CLOUDINARY = { cloudName: 'step-shoes', apiKey: '123456789012345', apiSecret: 'shh-secret' };

function serviceWith(media: MediaConfig): ProductImageUploadService {
  return new ProductImageUploadService(new ConfigService({ media }));
}

function context(): CompanyContext {
  return { id: COMPANY_ID } as CompanyContext;
}

describe('signCloudinaryParams', () => {
  it("matches Cloudinary's documented signing example", () => {
    // From Cloudinary's "Generating authentication signatures" guide.
    expect(
      signCloudinaryParams(
        {
          timestamp: '1315060510',
          public_id: 'sample_image',
          eager: 'w_400,h_300,c_pad|w_260,h_200,c_crop',
        },
        'abcd',
      ),
    ).toBe('bfd09f95f331f558cbd1320e67aa8d488770583e');
  });

  it('does not depend on the order the parameters were given in', () => {
    expect(signCloudinaryParams({ b: '2', a: '1' }, 's')).toBe(
      signCloudinaryParams({ a: '1', b: '2' }, 's'),
    );
  });
});

describe('productImageStorageKey', () => {
  it("puts every key under the company's own folder", () => {
    const id = new Types.ObjectId();
    expect(productImageStorageKey(COMPANY_ID, id)).toBe(
      `stocker/${COMPANY_ID}/products/${id.toHexString()}`,
    );
  });

  it('never repeats a key', () => {
    expect(productImageStorageKey(COMPANY_ID)).not.toBe(productImageStorageKey(COMPANY_ID));
  });
});

describe('ProductImageUploadService', () => {
  it('refuses with IMAGE_UPLOAD_NOT_CONFIGURED (503) when Cloudinary is not set up', () => {
    const service = serviceWith({ cloudinary: null });

    let thrown: unknown;
    try {
      service.createTicket(context());
    } catch (error: unknown) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(AppException);
    expect((thrown as AppException).getErrorCode()).toBe(ErrorCode.IMAGE_UPLOAD_NOT_CONFIGURED);
    expect((thrown as AppException).getStatus()).toBe(503);
  });

  it('issues a signed ticket for one file in the company folder', () => {
    const service = serviceWith({ cloudinary: CLOUDINARY });
    const now = new Date('2026-11-27T10:00:00.000Z');

    const ticket = service.createTicket(context(), now);

    expect(ticket.uploadUrl).toBe('https://api.cloudinary.com/v1_1/step-shoes/image/upload');
    expect(ticket.fileField).toBe('file');
    expect(ticket.storageKey.startsWith(`stocker/${COMPANY_ID}/products/`)).toBe(true);

    const { signature, api_key: apiKey, ...signed } = ticket.fields;
    expect(apiKey).toBe(CLOUDINARY.apiKey);
    expect(signed).toEqual({
      allowed_formats: PRODUCT_IMAGE_FORMATS,
      public_id: ticket.storageKey,
      timestamp: String(Math.floor(now.getTime() / 1000)),
      transformation: PRODUCT_IMAGE_INCOMING_TRANSFORMATION,
    });
    // Everything but the key and the signature itself is covered by it, so
    // a client cannot change the folder, the formats or the size cap.
    expect(signature).toBe(signCloudinaryParams(signed, CLOUDINARY.apiSecret));
  });

  it('never puts the API secret in the ticket', () => {
    const ticket = serviceWith({ cloudinary: CLOUDINARY }).createTicket(context());
    expect(JSON.stringify(ticket)).not.toContain(CLOUDINARY.apiSecret);
  });
});

describe('CLOUDINARY_URL configuration', () => {
  const original = process.env.CLOUDINARY_URL;
  afterEach(() => {
    if (original === undefined) delete process.env.CLOUDINARY_URL;
    else process.env.CLOUDINARY_URL = original;
  });

  it('parses the dashboard connection string', () => {
    process.env.CLOUDINARY_URL = 'cloudinary://123456789012345:abc-DEF_ghi@step-shoes';
    expect(configuration().media.cloudinary).toEqual({
      cloudName: 'step-shoes',
      apiKey: '123456789012345',
      apiSecret: 'abc-DEF_ghi',
    });
  });

  it('treats unset or empty as "uploads disabled"', () => {
    delete process.env.CLOUDINARY_URL;
    expect(configuration().media.cloudinary).toBeNull();
    process.env.CLOUDINARY_URL = '';
    expect(configuration().media.cloudinary).toBeNull();
  });

  const BASE_ENV = {
    MONGODB_URI: 'mongodb://127.0.0.1:27017/stocker',
    JWT_ACCESS_SECRET: 'a'.repeat(40),
    JWT_REFRESH_SECRET: 'b'.repeat(40),
  };

  it('accepts an empty value at boot', () => {
    expect(() => validateEnv({ ...BASE_ENV, CLOUDINARY_URL: '' })).not.toThrow();
  });

  it('refuses a malformed value at boot without printing it', () => {
    const value = 'https://not-cloudinary.example/secret-value';
    expect(() => validateEnv({ ...BASE_ENV, CLOUDINARY_URL: value })).toThrow(/CLOUDINARY_URL/);
    expect(() => validateEnv({ ...BASE_ENV, CLOUDINARY_URL: value })).not.toThrow(/secret-value/);
  });
});
