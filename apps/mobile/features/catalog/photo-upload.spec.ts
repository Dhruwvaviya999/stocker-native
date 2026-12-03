/**
 * The direct-to-storage photo upload: the multipart body it builds from a
 * ticket, the image it hands back for the product, and how it fails.
 */

import { ApiError } from '@/lib/api';

import { PhotoUploadError, photoUploadMessage, postWithXhr, sendPhoto } from './photo-upload';
import type { ImageUploadTicket } from './types';

/*
 * Jest runs on Node, whose FormData turns a `{ uri, name, type }` file
 * descriptor into "[object Object]". The app runs on React Native's, which
 * streams the file from `uri`; use that one so the test sees what ships.
 */
const NodeFormData = globalThis.FormData;
beforeAll(() => {
  globalThis.FormData = jest.requireActual<{ default: typeof FormData }>(
    'react-native/Libraries/Network/FormData',
  ).default;
});
afterAll(() => {
  globalThis.FormData = NodeFormData;
});

const TICKET: ImageUploadTicket = {
  uploadUrl: 'https://api.cloudinary.com/v1_1/step/image/upload',
  fileField: 'file',
  fields: { api_key: '111', public_id: 'stocker/c-1/products/abc', signature: 'sig', timestamp: '1' },
  storageKey: 'stocker/c-1/products/abc',
};

const PHOTO = { uri: 'file:///cache/photo-1.jpg', mimeType: 'image/jpeg', fileName: 'photo-1.jpg' };

function respond(status: number, body: unknown): jest.Mock {
  return jest.fn().mockResolvedValue({
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(body),
  });
}

/** React Native's FormData exposes its parts; read them without caring how. */
function parts(body: unknown): { fieldName: string; string?: string; uri?: string }[] {
  const form = body as {
    getParts?: () => { headers: Record<string, string>; string?: string; uri?: string }[];
  };
  if (form.getParts === undefined) throw new Error('not a React Native FormData');
  return form.getParts().map((part) => {
    const disposition = part.headers['content-disposition'] ?? '';
    const fieldName = /name="([^"]+)"/.exec(disposition)?.[1] ?? '';
    return {
      fieldName,
      ...(part.string === undefined ? {} : { string: part.string }),
      ...(part.uri === undefined ? {} : { uri: part.uri }),
    };
  });
}

describe('sendPhoto', () => {
  it('posts every ticket field verbatim, plus the file, to the upload URL', async () => {
    const fetchImpl = respond(200, { secure_url: 'https://res.cloudinary.com/step/a.jpg' });

    await sendPhoto(TICKET, PHOTO, fetchImpl);

    const [url, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(TICKET.uploadUrl);
    expect(init.method).toBe('POST');
    // No auth header: storage is not our API, and the ticket is the authority.
    expect(init.headers).toBeUndefined();

    const sent = parts(init.body);
    for (const [name, value] of Object.entries(TICKET.fields)) {
      expect(sent).toContainEqual({ fieldName: name, string: value });
    }
    expect(sent).toContainEqual({ fieldName: 'file', uri: PHOTO.uri });
  });

  it("returns the stored URL and size, with the ticket's storage key", async () => {
    const fetchImpl = respond(200, {
      secure_url: 'https://res.cloudinary.com/step/a.jpg',
      width: 1200,
      height: 1200,
      public_id: 'ignored-in-favour-of-the-ticket',
    });

    await expect(sendPhoto(TICKET, PHOTO, fetchImpl)).resolves.toEqual({
      url: 'https://res.cloudinary.com/step/a.jpg',
      width: 1200,
      height: 1200,
      storageKey: TICKET.storageKey,
    });
  });

  it('reports a refusal from storage as rejected', async () => {
    const fetchImpl = respond(400, { error: { message: 'Invalid image file' } });

    await expect(sendPhoto(TICKET, PHOTO, fetchImpl)).rejects.toEqual(
      new PhotoUploadError('rejected'),
    );
  });

  it('reports no answer from storage as a network failure', async () => {
    const fetchImpl = jest.fn().mockRejectedValue(new TypeError('Network request failed'));

    const failure = sendPhoto(TICKET, PHOTO, fetchImpl);

    await expect(failure).rejects.toBeInstanceOf(PhotoUploadError);
    await expect(failure).rejects.toHaveProperty('reason', 'network');
  });
});

/**
 * A stand-in for React Native's XMLHttpRequest: records what was sent and lets
 * the test answer, or fail, the request.
 */
class FakeXhr {
  static last: FakeXhr | null = null;
  method = '';
  url = '';
  body: unknown = null;
  status = 0;
  responseText = '';
  aborted = false;
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;

  constructor() {
    FakeXhr.last = this;
  }

  open(method: string, url: string): void {
    this.method = method;
    this.url = url;
  }

  send(body: unknown): void {
    this.body = body;
  }

  abort(): void {
    this.aborted = true;
  }
}

describe('postWithXhr', () => {
  const RealXhr = globalThis.XMLHttpRequest;
  beforeEach(() => {
    FakeXhr.last = null;
    globalThis.XMLHttpRequest = FakeXhr as unknown as typeof XMLHttpRequest;
  });
  afterEach(() => {
    globalThis.XMLHttpRequest = RealXhr;
  });

  it('is what sendPhoto uses by default, so the file part never meets expo/fetch', async () => {
    // Expo's global fetch throws on a `{ uri }` file part; XMLHttpRequest streams it.
    const upload = sendPhoto(TICKET, PHOTO);
    const xhr = FakeXhr.last;
    if (xhr === null) throw new Error('no request was opened');

    expect(xhr.method).toBe('POST');
    expect(xhr.url).toBe(TICKET.uploadUrl);
    expect(parts(xhr.body)).toContainEqual({ fieldName: 'file', uri: PHOTO.uri });

    xhr.status = 200;
    xhr.responseText = JSON.stringify({ secure_url: 'https://res.cloudinary.com/step/a.jpg' });
    xhr.onload?.();

    await expect(upload).resolves.toMatchObject({ url: 'https://res.cloudinary.com/step/a.jpg' });
  });

  it('reports a dropped connection as a network failure', async () => {
    const upload = sendPhoto(TICKET, PHOTO);
    FakeXhr.last?.onerror?.();

    await expect(upload).rejects.toHaveProperty('reason', 'network');
  });

  it('reports a storage refusal as rejected', async () => {
    const upload = sendPhoto(TICKET, PHOTO);
    const xhr = FakeXhr.last;
    if (xhr === null) throw new Error('no request was opened');
    xhr.status = 400;
    xhr.responseText = JSON.stringify({ error: { message: 'Invalid image file' } });
    xhr.onload?.();

    await expect(upload).rejects.toHaveProperty('reason', 'rejected');
  });

  it('aborts the request when the signal fires', async () => {
    const controller = new AbortController();
    const request = postWithXhr(TICKET.uploadUrl, {
      method: 'POST',
      body: new FormData(),
      signal: controller.signal,
    });
    controller.abort();

    await expect(request).rejects.toThrow('Upload aborted.');
    expect(FakeXhr.last?.aborted).toBe(true);
  });
});

describe('photoUploadMessage', () => {
  it('explains each storage failure', () => {
    expect(photoUploadMessage(new PhotoUploadError('network'))).toContain('Check your connection');
    expect(photoUploadMessage(new PhotoUploadError('rejected'))).toContain('JPG or PNG');
  });

  it('uses the API message when the ticket was refused', () => {
    const error = new ApiError('x', { code: 'IMAGE_UPLOAD_NOT_CONFIGURED', status: 503 });
    expect(photoUploadMessage(error)).toBe("Photo upload isn't set up yet. Ask your administrator.");
  });
});
