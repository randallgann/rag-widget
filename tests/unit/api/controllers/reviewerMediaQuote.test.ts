import { it, expect, jest, beforeEach } from '@jest/globals';
import type { NextFunction, Request, Response } from 'express';

/**
 * The reviewer's #43 re-review repro (docs/review/issue-43-p1/01-reviewer-media-quote.test.ts.txt),
 * unchanged. The fixture's other cases are contentController.uploadOwnership.test.ts's own and live
 * there.
 *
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

it('review: an existing media content source cannot obtain a retry quote', async () => {
 const CS = (await import('../../../../src/db/models/ContentSource')).default;
 const billing = await import('../../../../src/services/content/contentBilling');
 (CS.findByPk as jest.Mock<AsyncFn>).mockResolvedValue({ id: 'cs-media', userId: 'user-A', widgetId: 'w-A', sourceType: 'upload', processingStatus: 'failed', metadata: {format: 'mp3', gcsPath: A_MEDIA.filePath} });
 (billing.contentTarget as jest.Mock).mockReturnValue({kind:'upload', gcsPath:A_MEDIA.filePath});
 const res=await call(quoteWidgetContent,{contentId:'cs-media'});
 expect(res.status).toBe(415);
 expect(mockQuoteContent).not.toHaveBeenCalled();
});
