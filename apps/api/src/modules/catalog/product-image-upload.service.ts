import { createHash } from 'node:crypto';

import { HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Types } from 'mongoose';

import { AppException, ErrorCode } from '@/common';
import type { AppConfig, CloudinaryConfig } from '@/config';
import type { CompanyContext } from '@/modules/authz/authz.types';

import type { ImageUploadTicketView } from './dto/catalog-response.dto';

/** First segment of every product image's storage key; the company id follows it. */
export const PRODUCT_IMAGE_KEY_ROOT = 'stocker';

/** What a phone camera or gallery produces. Anything else is refused by Cloudinary. */
export const PRODUCT_IMAGE_FORMATS = 'jpg,png,webp';

/**
 * Applied by Cloudinary as the file arrives: the longest side is capped, so a
 * 12-megapixel photo is stored at a size a phone screen can use.
 */
export const PRODUCT_IMAGE_INCOMING_TRANSFORMATION = 'c_limit,h_1600,w_1600';

export const IMAGE_UPLOAD_NOT_CONFIGURED_MESSAGE = 'Photo upload is not set up on this server.';

/**
 * `stocker/<companyId>/products/<random id>`. Chosen by the server, so a client
 * cannot overwrite another file or write outside its own company's folder.
 */
export function productImageStorageKey(
  companyId: string,
  imageId: Types.ObjectId = new Types.ObjectId(),
): string {
  return `${PRODUCT_IMAGE_KEY_ROOT}/${companyId}/products/${imageId.toHexString()}`;
}

/**
 * Cloudinary's upload signature: parameters sorted by name, joined as
 * `name=value` with `&`, the API secret appended, then SHA-1 hex. Values are
 * not URL-encoded. Pure, so it is tested against Cloudinary's documented example.
 */
export function signCloudinaryParams(
  params: Readonly<Record<string, string>>,
  apiSecret: string,
): string {
  const payload = Object.keys(params)
    .sort()
    .map((key) => `${key}=${params[key] ?? ''}`)
    .join('&');
  return createHash('sha1').update(payload + apiSecret).digest('hex');
}

/**
 * Signs direct-to-Cloudinary uploads of product photos.
 *
 * The photo never passes through this server: the client asks for a ticket,
 * posts the file to Cloudinary with the ticket's fields, then saves the
 * returned URL on the product through the ordinary create/update routes. The
 * API secret only ever signs; it is never sent anywhere.
 *
 * Every signed value (key, formats, size cap) is fixed here, and Cloudinary
 * rejects an upload whose fields do not match the signature, so a client can
 * use a ticket only for what it was issued for. Cloudinary also refuses a
 * signature more than an hour old.
 */
@Injectable()
export class ProductImageUploadService {
  private readonly cloudinary: CloudinaryConfig | null;

  constructor(configService: ConfigService) {
    this.cloudinary = configService.getOrThrow<AppConfig['media']>('media').cloudinary;
  }

  createTicket(context: CompanyContext, now: Date = new Date()): ImageUploadTicketView {
    if (this.cloudinary === null) {
      throw new AppException(
        ErrorCode.IMAGE_UPLOAD_NOT_CONFIGURED,
        IMAGE_UPLOAD_NOT_CONFIGURED_MESSAGE,
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }

    const storageKey = productImageStorageKey(context.id);
    const signed = {
      allowed_formats: PRODUCT_IMAGE_FORMATS,
      public_id: storageKey,
      timestamp: String(Math.floor(now.getTime() / 1000)),
      transformation: PRODUCT_IMAGE_INCOMING_TRANSFORMATION,
    };

    return {
      uploadUrl: `https://api.cloudinary.com/v1_1/${this.cloudinary.cloudName}/image/upload`,
      fileField: 'file',
      fields: {
        ...signed,
        api_key: this.cloudinary.apiKey,
        signature: signCloudinaryParams(signed, this.cloudinary.apiSecret),
      },
      storageKey,
    };
  }
}
