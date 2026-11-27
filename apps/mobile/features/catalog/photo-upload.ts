/**
 * Sends one product photo straight to image storage, using a signed ticket
 * from the API. The photo's bytes never pass through the API.
 *
 * Deliberately NOT through `@/lib/api`: that client adds our auth header,
 * company header and base URL, and none of them belong on a request to the
 * storage provider. The ticket is all the authority the upload needs.
 */

import { getUserMessage, normalizeError } from '@/lib/api';

import { requestImageUpload } from './api';
import { uploadedImageSchema, type ImageUploadTicket, type ProductImageInput } from './types';

/** Mirrors the API's limit (`MAX_PRODUCT_IMAGES`). */
export const MAX_PRODUCT_PHOTOS = 8;

/** A phone upload of a few hundred KB on a weak shop connection. */
const UPLOAD_TIMEOUT_MS = 60_000;

const DEFAULT_MIME_TYPE = 'image/jpeg';
const DEFAULT_FILE_NAME = 'photo.jpg';

/** The parts of an `expo-image-picker` asset an upload needs. */
export interface PickedPhoto {
  uri: string;
  mimeType?: string | null | undefined;
  fileName?: string | null | undefined;
}

/** The storage provider refused or never answered. Not an API error. */
export class PhotoUploadError extends Error {
  constructor(readonly reason: 'network' | 'rejected') {
    super(reason === 'network' ? 'Photo upload did not reach storage.' : 'Storage refused the photo.');
    this.name = 'PhotoUploadError';
    Object.setPrototypeOf(this, PhotoUploadError.prototype);
  }
}

/** Posts the photo with the ticket's fields; resolves to the image to save on the product. */
export async function sendPhoto(
  ticket: ImageUploadTicket,
  photo: PickedPhoto,
  fetchImpl: typeof fetch = fetch,
): Promise<ProductImageInput> {
  const body = new FormData();
  for (const [name, value] of Object.entries(ticket.fields)) {
    body.append(name, value);
  }
  // React Native's FormData takes a `{ uri, name, type }` descriptor for a
  // file and streams it from disk; the DOM typings only know Blob.
  body.append(ticket.fileField, {
    uri: photo.uri,
    name: photo.fileName ?? DEFAULT_FILE_NAME,
    type: photo.mimeType ?? DEFAULT_MIME_TYPE,
  } as unknown as Blob);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), UPLOAD_TIMEOUT_MS);
  let response: Response;
  try {
    response = await fetchImpl(ticket.uploadUrl, {
      method: 'POST',
      body,
      signal: controller.signal,
    });
  } catch {
    throw new PhotoUploadError('network');
  } finally {
    clearTimeout(timer);
  }

  if (!response.ok) throw new PhotoUploadError('rejected');

  const parsed = uploadedImageSchema.safeParse(await response.json().catch(() => null));
  if (!parsed.success) throw new PhotoUploadError('rejected');

  const { secure_url: url, width, height } = parsed.data;
  return {
    url,
    storageKey: ticket.storageKey,
    ...(width === undefined ? {} : { width }),
    ...(height === undefined ? {} : { height }),
  };
}

/** Asks the API for a ticket, then uploads. One ticket per photo. */
export async function uploadProductPhoto(photo: PickedPhoto): Promise<ProductImageInput> {
  const ticket = await requestImageUpload();
  return sendPhoto(ticket, photo);
}

/** The sentence shown when an upload fails, whichever half failed. */
export function photoUploadMessage(error: unknown): string {
  if (error instanceof PhotoUploadError) {
    return error.reason === 'network'
      ? "The photo couldn't be uploaded. Check your connection and try again."
      : "The photo couldn't be uploaded. Use a JPG or PNG photo and try again.";
  }
  return getUserMessage(normalizeError(error));
}
