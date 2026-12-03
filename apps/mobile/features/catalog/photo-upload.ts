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

/** The slice of `fetch` an upload needs: POST a form, read `ok` and the JSON body. */
export type UploadPost = (
  url: string,
  init: { method: 'POST'; body: FormData; signal: AbortSignal },
) => Promise<{ ok: boolean; json: () => Promise<unknown> }>;

/**
 * Posts through React Native's own XMLHttpRequest, not the global `fetch`.
 *
 * Since SDK 57, Expo replaces the global `fetch` with `expo/fetch`, whose
 * FormData encoder cannot read React Native's `{ uri, name, type }` file part.
 * It threw before a byte was sent, so every photo failed as a "network" error.
 * XMLHttpRequest is still React Native's, and its native networking streams the
 * file from `uri` the way `fetch` used to.
 */
export const postWithXhr: UploadPost = (url, { method, body, signal }) =>
  new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const onAbort = (): void => {
      xhr.abort();
      reject(new Error('Upload aborted.'));
    };
    if (signal.aborted) {
      reject(new Error('Upload aborted.'));
      return;
    }
    signal.addEventListener('abort', onAbort);

    xhr.onload = () => {
      signal.removeEventListener('abort', onAbort);
      const text = xhr.responseText;
      resolve({
        ok: xhr.status >= 200 && xhr.status < 300,
        json: () => Promise.resolve().then(() => JSON.parse(text) as unknown),
      });
    };
    xhr.onerror = () => {
      signal.removeEventListener('abort', onAbort);
      reject(new TypeError('Network request failed'));
    };

    xhr.open(method, url);
    xhr.send(body);
  });

/** Posts the photo with the ticket's fields; resolves to the image to save on the product. */
export async function sendPhoto(
  ticket: ImageUploadTicket,
  photo: PickedPhoto,
  fetchImpl: UploadPost = postWithXhr,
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
  let response: Awaited<ReturnType<UploadPost>>;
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
