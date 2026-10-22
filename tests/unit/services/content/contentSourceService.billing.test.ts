import { describe, it, expect, jest, beforeEach } from '@jest/globals';

/**
 * Issue #34 P3-R13 in the content service: a YouTube (or media) source is charged BEFORE its job is
 * published; a refused charge leaves nothing behind; a failed publish refunds the attempt; a retry
 * of YouTube or media is a new charge (and now carries the transcriptor's video_url, which the old
 * retry job lacked, so it was silently dropped); URL and document sources stay free.
 */

type AsyncFn = (...a: unknown[]) => Promise<unknown>;
const order: string[] = [];

jest.mock('../../../../src/db/models/KnowledgeContext', () => ({ __esModule: true, default: {} }));
jest.mock('../../../../src/config/logger', () => ({ logger: { debug: jest.fn(), error: jest.fn(), info: jest.fn(), warn: jest.fn() } }));
jest.mock('../../../../src/config/environment', () => ({ config: { gcp: { projectId: 'test-project' }, kernelApi: { baseUrl: 'http://k', authType: 'bearer' } } }));

const mockContentCreate = jest.fn<AsyncFn>();
const mockContentFindByPk = jest.fn<AsyncFn>();
jest.mock('../../../../src/db/models/ContentSource', () => ({
  __esModule: true,
  default: { create: (...a: unknown[]) => mockContentCreate(...a), findByPk: (...a: unknown[]) => mockContentFindByPk(...a) },
}));
const mockWidgetFindByPk = jest.fn<AsyncFn>();
jest.mock('../../../../src/db/models/Widget', () => ({ __esModule: true, default: { findByPk: (...a: unknown[]) => mockWidgetFindByPk(...a) } }));
jest.mock('../../../../src/db/models/Channel', () => ({ __esModule: true, default: {} }));
jest.mock('../../../../src/db/models/Folder', () => ({ __esModule: true, default: {} }));
jest.mock('../../../../src/services/kernel/kernelService', () => ({ kernelService: {} }));
jest.mock('../../../../src/services/widget/widgetService', () => ({ widgetService: { initializeWidgetKernel: jest.fn() } }));

const published: Array<Record<string, unknown>> = [];
const mockPublish = jest.fn<AsyncFn>();
jest.mock('@google-cloud/pubsub', () => ({
  PubSub: jest.fn().mockImplementation(() => ({
    topic: () => ({
      publishMessage: (msg: { data: Buffer }) => {
        order.push('publish');
        published.push(JSON.parse(msg.data.toString()));
        return mockPublish();
      },
    }),
  })),
}));
jest.mock('@google-cloud/storage', () => ({ Storage: jest.fn().mockImplementation(() => ({})) }));

const mockCharge = jest.fn<AsyncFn>();
const mockRefund = jest.fn<AsyncFn>();
jest.mock('../../../../src/services/content/contentBilling', () => {
  // contentTarget as in contentBilling (the real module loads the db config): YouTube and media are paid.
  const contentTarget = (source: { sourceType: string; metadata?: { youtubeVideoId?: string; gcsPath?: string; format?: string } }) => {
    const meta = source.metadata || {};
    if (source.sourceType === 'youtube' && meta.youtubeVideoId) return { kind: 'youtube', youtubeVideoId: meta.youtubeVideoId };
    if (source.sourceType === 'upload' && meta.gcsPath && !['pdf', 'docx', 'doc', 'txt'].includes((meta.format || '').toLowerCase())) {
      return { kind: 'upload', gcsPath: meta.gcsPath };
    }
    return null;
  };
  return {
    __esModule: true,
    contentTarget,
    chargeContentAttempt: (...a: unknown[]) => { order.push('charge'); return mockCharge(...a); },
    refundContentAttempt: (...a: unknown[]) => mockRefund(...a),
  };
});

import { contentSourceService } from '../../../../src/services/content/contentSourceService';

const USER = 'user-1';

function sourceRow(overrides: Record<string, unknown>) {
  const row: Record<string, unknown> & { update: jest.Mock; destroy: jest.Mock } = {
    id: 'cs-1', widgetId: 'w1', userId: USER, title: 'A video', processingStatus: 'pending',
    update: jest.fn((patch: unknown) => { Object.assign(row, patch); return Promise.resolve(row); }),
    destroy: jest.fn(() => { order.push('destroy'); return Promise.resolve(); }),
    ...overrides,
  };
  return row;
}

beforeEach(() => {
  jest.clearAllMocks();
  order.length = 0;
  published.length = 0;
  mockWidgetFindByPk.mockResolvedValue({ id: 'w1', userId: USER, kernelStatus: 'created' });
  mockPublish.mockResolvedValue('m1');
  mockCharge.mockResolvedValue('content:cs-1:qt_X');
});

describe('adding YouTube content', () => {
  it('charges the quote before the job is published, with the server-side target', async () => {
    mockContentCreate.mockImplementation((data: unknown) => Promise.resolve(sourceRow(data as Record<string, unknown>)));

    await contentSourceService.createYouTubeContent('w1', USER, { youtubeVideoId: 'dQw4w9WgXcQ', title: 'A video', durationSeconds: 1 }, 'qt_X');

    expect(mockCharge).toHaveBeenCalledWith(USER, 'w1', 'cs-1', { kind: 'youtube', youtubeVideoId: 'dQw4w9WgXcQ' }, 'qt_X', 'pending'); // R20: claimed from pending
    expect(order).toEqual(['charge', 'publish']);
    expect(published[0]).toMatchObject({ video_url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', content_source_id: 'cs-1' });
  });

  it('a refused charge removes the new row and publishes nothing', async () => {
    mockContentCreate.mockImplementation((data: unknown) => Promise.resolve(sourceRow(data as Record<string, unknown>)));
    mockCharge.mockRejectedValue(new Error('quote conflict'));

    await expect(contentSourceService.createYouTubeContent('w1', USER, { youtubeVideoId: 'dQw4w9WgXcQ', title: 'A video' })).rejects.toThrow('quote conflict');
    expect(order).toEqual(['charge', 'destroy']);
  });

  it('a failed publish refunds the attempt and marks the source failed', async () => {
    const row = sourceRow({ sourceType: 'youtube', metadata: { youtubeVideoId: 'dQw4w9WgXcQ' } });
    mockContentCreate.mockResolvedValue(row);
    mockPublish.mockRejectedValue(new Error('pubsub down'));

    await expect(contentSourceService.createYouTubeContent('w1', USER, { youtubeVideoId: 'dQw4w9WgXcQ', title: 'A video' }, 'qt_X')).rejects.toThrow();
    expect(row.update).toHaveBeenCalledWith(expect.objectContaining({ processingStatus: 'failed' }));
    expect(mockRefund).toHaveBeenCalledWith('cs-1', 'could not be queued for processing', 'content:cs-1:qt_X'); // R21/R22: that attempt
  });

  it('a document upload is free: no charge', async () => {
    mockContentCreate.mockImplementation((data: unknown) => Promise.resolve(sourceRow(data as Record<string, unknown>)));
    await contentSourceService.createUploadContent('w1', USER, {
      title: 'Doc', originalFilename: 'a.pdf', fileSize: 10, mimeType: 'application/pdf', format: 'pdf', gcsPath: 'gs://b/a.pdf',
    });
    expect(mockCharge).not.toHaveBeenCalled();
    expect(order).toEqual(['publish']);
  });
});

describe('retry', () => {
  it('a YouTube retry is a new charge before the (now complete) job is republished', async () => {
    mockContentFindByPk.mockResolvedValue(sourceRow({ sourceType: 'youtube', processingStatus: 'failed', metadata: { youtubeVideoId: 'dQw4w9WgXcQ' } }));

    await contentSourceService.retry('cs-1', USER, 'qt_Y');

    expect(mockCharge).toHaveBeenCalledWith(USER, 'w1', 'cs-1', { kind: 'youtube', youtubeVideoId: 'dQw4w9WgXcQ' }, 'qt_Y', 'failed'); // R20: claimed from failed
    expect(order).toEqual(['charge', 'publish']);
    expect(published[0]).toMatchObject({ video_url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', correlation: { content_source_id: 'cs-1' } });
  });

  it('a refused retry charge changes nothing', async () => {
    const row = sourceRow({ sourceType: 'youtube', processingStatus: 'failed', metadata: { youtubeVideoId: 'dQw4w9WgXcQ' } });
    mockContentFindByPk.mockResolvedValue(row);
    mockCharge.mockRejectedValue(new Error('short balance'));

    await expect(contentSourceService.retry('cs-1', USER, 'qt_Y')).rejects.toThrow('short balance');
    expect(row.update).not.toHaveBeenCalled();
    expect(mockPublish).not.toHaveBeenCalled();
  });

  it('a URL retry is free', async () => {
    mockContentFindByPk.mockResolvedValue(sourceRow({ sourceType: 'url', processingStatus: 'failed', metadata: { url: 'https://example.com' } }));
    await contentSourceService.retry('cs-1', USER);
    expect(mockCharge).not.toHaveBeenCalled();
    expect(order).toEqual(['publish']);
  });
});

describe('#43: widget media uploads are refused until #44 (the documents-only gate, unmocked)', () => {
  it.each(['mp3', 'mp4', 'webm'])('adding %s upload content: 415, nothing created, charged or published', async format => {
    await expect(contentSourceService.createUploadContent('w1', USER, {
      title: 'Talk', originalFilename: `talk.${format}`, fileSize: 10, mimeType: 'audio/mpeg', format, gcsPath: `gs://b/talk.${format}`,
    }, 'qt_X')).rejects.toMatchObject({ statusCode: 415, message: 'Audio and video upload is coming soon. You can upload PDF, DOCX or TXT files.' });
    expect(mockContentCreate).not.toHaveBeenCalled();
    expect(mockCharge).not.toHaveBeenCalled();
    expect(mockPublish).not.toHaveBeenCalled();
  });

  it('retrying a pre-existing media upload source: 415, no charge, the source unchanged', async () => {
    const row = sourceRow({ sourceType: 'upload', processingStatus: 'failed', metadata: { gcsPath: 'gs://b/talk.mp3', format: 'mp3' } });
    mockContentFindByPk.mockResolvedValue(row);
    await expect(contentSourceService.retry('cs-1', USER, 'qt_Y')).rejects.toMatchObject({ statusCode: 415 });
    expect(mockCharge).not.toHaveBeenCalled();
    expect(mockPublish).not.toHaveBeenCalled();
    expect(row.processingStatus).toBe('failed');
  });
});
