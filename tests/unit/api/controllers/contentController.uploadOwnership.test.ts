import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { NextFunction, Request, Response } from 'express';

/**
 * Issue #43, the widget content path-trust gap: POST /api/widgets/:widgetId/content/upload (and the
 * content quote's `upload` branch) take the caller's own upload by id (or its stored path, matched
 * only among the caller's rows). The file's path, type, format, name and size come from that row;
 * whatever the client sends for them is ignored. Another user's upload is a 404 (no existence
 * leak), and audio or video is a 415 with nothing created or charged.
 */

type AsyncFn = (...a: unknown[]) => Promise<unknown>;
type Row = Record<string, unknown>;

jest.mock('../../../../src/config/logger', () => ({
  __esModule: true,
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.mock('../../../../src/services/userService', () => ({
  userService: { getUserByAuth0Id: (auth0Id: string) => Promise.resolve(auth0Id === 'auth0|A' ? { id: 'user-A' } : null) },
}));

const uploads: Row[] = [];
const mockUploadFindOne = jest.fn<AsyncFn>(async (options: unknown) => {
  const where = (options as { where: Row }).where;
  return uploads.find(u => Object.entries(where).every(([k, v]) => u[k] === v)) ?? null;
});
jest.mock('../../../../src/db/models/Upload', () => ({ __esModule: true, default: { findOne: (...a: unknown[]) => mockUploadFindOne(...a) } }));
jest.mock('../../../../src/db/models/ContentSource', () => ({ __esModule: true, default: { findByPk: jest.fn() } }));

const mockCreateUploadContent = jest.fn<AsyncFn>();
const mockFindAllByWidget = jest.fn<AsyncFn>();
jest.mock('../../../../src/services/content', () => ({
  __esModule: true,
  contentSourceService: {
    createUploadContent: (...a: unknown[]) => mockCreateUploadContent(...a),
    findAllByWidget: (...a: unknown[]) => mockFindAllByWidget(...a),
  },
}));
const mockQuoteContent = jest.fn<AsyncFn>();
jest.mock('../../../../src/services/content/contentBilling', () => ({
  __esModule: true,
  ContentAlreadyProcessing: class extends Error {},
  ContentInsufficientBalance: class extends Error {},
  ContentNotPriceable: class extends Error {},
  ContentQuoteConflict: class extends Error {},
  contentTarget: jest.fn(),
  quoteContent: (...a: unknown[]) => mockQuoteContent(...a),
}));
jest.mock('../../../../src/services/billing/walletDisplay', () => ({ insufficientBalanceBody: jest.fn() }));

import { addUpload, quoteWidgetContent } from '../../../../src/api/controllers/contentController';

const A_DOC = { id: 'up-A', userId: 'user-A', title: 'Slides', originalFilename: 'slides.pdf', fileSize: 1234, mimeType: 'application/pdf', format: 'pdf', filePath: 'gs://bucket/uploads/user-A/slides.pdf' };
const A_MEDIA = { id: 'up-A-mp3', userId: 'user-A', title: 'Talk', originalFilename: 'talk.mp3', fileSize: 999, mimeType: 'audio/mpeg', format: 'mp3', filePath: 'gs://bucket/uploads/user-A/talk.mp3' };
const B_DOC = { id: 'up-B', userId: 'user-B', title: 'B private', originalFilename: 'b.pdf', fileSize: 10, mimeType: 'application/pdf', format: 'pdf', filePath: 'gs://bucket/uploads/user-B/b.pdf' };

async function call(handler: typeof addUpload, body: Row) {
  const req = { user: { userId: 'auth0|A' }, params: { widgetId: 'w-A' }, body } as unknown as Request;
  const json = jest.fn();
  const status = jest.fn(() => ({ json }));
  const next = jest.fn() as unknown as NextFunction;
  await handler(req, { status } as unknown as Response, next);
  return { status: (status.mock.calls[0] as unknown[] | undefined)?.[0], body: json.mock.calls[0]?.[0] as Row | undefined, next };
}

beforeEach(() => {
  jest.clearAllMocks();
  uploads.splice(0, uploads.length, { ...A_DOC }, { ...A_MEDIA }, { ...B_DOC });
  mockCreateUploadContent.mockResolvedValue({ id: 'cs-1' });
  mockFindAllByWidget.mockResolvedValue([]);
  mockQuoteContent.mockResolvedValue({ free: true, price_usd_micros: 0 });
});

describe('POST /api/widgets/:widgetId/content/upload', () => {
  it('derives everything from the caller\'s own upload; client-sent path, type and format are ignored', async () => {
    const res = await call(addUpload, {
      uploadId: 'up-A', title: 'My slides',
      gcsPath: B_DOC.filePath, mimeType: 'text/plain', format: 'txt', originalFilename: 'evil.txt', fileSize: 1,
    });
    expect(res.status).toBe(201);
    expect(mockUploadFindOne).toHaveBeenCalledWith({ where: { id: 'up-A', userId: 'user-A' } });
    expect(mockCreateUploadContent).toHaveBeenCalledWith('w-A', 'user-A', {
      title: 'My slides', description: undefined,
      originalFilename: 'slides.pdf', fileSize: 1234, mimeType: 'application/pdf', format: 'pdf', gcsPath: A_DOC.filePath,
    }, undefined);
  });

  it('a stored path is matched only among the caller\'s uploads', async () => {
    expect((await call(addUpload, { gcsPath: A_DOC.filePath })).status).toBe(201);
    expect(mockUploadFindOne).toHaveBeenLastCalledWith({ where: { filePath: A_DOC.filePath, userId: 'user-A' } });
  });

  it.each([
    ['B\'s upload id', { uploadId: 'up-B' }],
    ['B\'s stored path', { gcsPath: B_DOC.filePath }],
    ['an upload that does not exist', { uploadId: 'nope' }],
  ])('%s: 404 "Upload not found", nothing created', async (_case, body) => {
    const res = await call(addUpload, body);
    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({ message: 'Upload not found' });
    expect(mockCreateUploadContent).not.toHaveBeenCalled();
  });

  it('no upload named: 400', async () => {
    expect((await call(addUpload, { title: 'x' })).status).toBe(400);
    expect(mockCreateUploadContent).not.toHaveBeenCalled();
  });

  it('the caller\'s own audio or video: 415 "coming soon", nothing created or charged', async () => {
    const res = await call(addUpload, { uploadId: 'up-A-mp3' });
    expect(res.status).toBe(415);
    expect(res.body).toMatchObject({ code: 'MEDIA_UNAVAILABLE', message: 'Audio and video upload is coming soon. You can upload PDF, DOCX or TXT files.' });
    expect(mockCreateUploadContent).not.toHaveBeenCalled();
  });
});

describe('POST /api/widgets/:widgetId/content/quote, type upload', () => {
  it('the caller\'s document is free', async () => {
    const res = await call(quoteWidgetContent, { type: 'upload', uploadId: 'up-A' });
    expect(res.status).toBe(200);
    expect(mockQuoteContent).toHaveBeenCalledWith('user-A', 'w-A', null);
  });

  it('B\'s upload: 404, nothing priced', async () => {
    expect((await call(quoteWidgetContent, { type: 'upload', uploadId: 'up-B' })).status).toBe(404);
    expect((await call(quoteWidgetContent, { type: 'upload', gcsPath: B_DOC.filePath, format: 'mp3' })).status).toBe(404);
    expect(mockQuoteContent).not.toHaveBeenCalled();
  });

  it('audio or video: 415, nothing priced', async () => {
    expect((await call(quoteWidgetContent, { type: 'upload', uploadId: 'up-A-mp3' })).status).toBe(415);
    expect(mockQuoteContent).not.toHaveBeenCalled();
  });
});

describe('POST /api/widgets/:widgetId/content/quote, a retry ({contentId})', () => {
  const ownedSource = (overrides: Row) => ({ id: 'cs-1', userId: 'user-A', widgetId: 'w-A', processingStatus: 'failed', ...overrides });
  const setRetry = async (source: Row, target: unknown) => {
    const CS = (await import('../../../../src/db/models/ContentSource')).default;
    const billing = await import('../../../../src/services/content/contentBilling');
    (CS.findByPk as unknown as jest.Mock<AsyncFn>).mockResolvedValue(source);
    (billing.contentTarget as unknown as jest.Mock).mockReturnValue(target);
  };

  it('a media upload source: 415 "coming soon", nothing priced', async () => {
    await setRetry(ownedSource({ sourceType: 'upload', metadata: { format: 'mp3', gcsPath: A_MEDIA.filePath } }), { kind: 'upload', gcsPath: A_MEDIA.filePath });
    const res = await call(quoteWidgetContent, { contentId: 'cs-1' });
    expect(res.status).toBe(415);
    expect(res.body).toMatchObject({ code: 'MEDIA_UNAVAILABLE', message: 'Audio and video upload is coming soon. You can upload PDF, DOCX or TXT files.' });
    expect(mockQuoteContent).not.toHaveBeenCalled();
  });

  it('a YouTube source is still priced for its retry', async () => {
    const target = { kind: 'youtube', youtubeVideoId: 'dQw4w9WgXcQ' };
    await setRetry(ownedSource({ sourceType: 'youtube', metadata: { youtubeVideoId: 'dQw4w9WgXcQ' } }), target);
    expect((await call(quoteWidgetContent, { contentId: 'cs-1' })).status).toBe(200);
    expect(mockQuoteContent).toHaveBeenCalledWith('user-A', 'w-A', target);
  });

  it('a document source is still quoted free', async () => {
    await setRetry(ownedSource({ sourceType: 'upload', metadata: { format: 'pdf', gcsPath: A_DOC.filePath } }), null);
    expect((await call(quoteWidgetContent, { contentId: 'cs-1' })).status).toBe(200);
    expect(mockQuoteContent).toHaveBeenCalledWith('user-A', 'w-A', null);
  });

  it("another account's source: 404, nothing priced", async () => {
    await setRetry(ownedSource({ userId: 'user-B', sourceType: 'youtube' }), { kind: 'youtube', youtubeVideoId: 'dQw4w9WgXcQ' });
    expect((await call(quoteWidgetContent, { contentId: 'cs-1' })).status).toBe(404);
    expect(mockQuoteContent).not.toHaveBeenCalled();
  });
});
