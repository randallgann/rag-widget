import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import { Op } from 'sequelize';

// Mock all dependencies BEFORE importing the module under test

jest.mock('@google-cloud/pubsub', () => ({
  PubSub: jest.fn().mockImplementation(() => ({
    subscription: jest.fn().mockReturnValue({
      exists: jest.fn().mockImplementation(() => Promise.resolve([true])),
      on: jest.fn(),
      close: jest.fn(),
    }),
  })),
}));

jest.mock('../../../../src/config/logger', () => ({
  __esModule: true,
  logger: {
    info: jest.fn(),
    debug: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  },
}));

jest.mock('../../../../src/config/environment', () => ({
  __esModule: true,
  config: {
    gcp: {
      projectId: 'test-project',
      pubsub: {
        videoProcessingStatusSubscription: 'test-status-sub',
      },
    },
  },
}));

// --- Model mocks ---

const mockVideoUpdate = jest.fn().mockImplementation(() => Promise.resolve());
const mockVideoStaticUpdate = jest.fn().mockImplementation(() => Promise.resolve([1]));
const mockVideoFindByPk = jest.fn();
const mockVideoFindOne = jest.fn();

jest.mock('../../../../src/db/models/Video', () => ({
  __esModule: true,
  default: {
    findByPk: (...args: any[]) => mockVideoFindByPk(...args),
    findOne: (...args: any[]) => mockVideoFindOne(...args),
    update: (...args: unknown[]) => mockVideoStaticUpdate(...args),
  },
}));

const mockChannelFindByPk = jest.fn();
jest.mock('../../../../src/db/models/Channel', () => ({
  __esModule: true,
  default: {
    findByPk: (...args: any[]) => mockChannelFindByPk(...args),
  },
}));

const mockUploadFindByPk = jest.fn();
// #34 R22: status writes are static updates pinned to the attempt read (one row matched here).
const mockUploadStaticUpdate = jest.fn().mockImplementation(() => Promise.resolve([1]));
jest.mock('../../../../src/db/models/Upload', () => ({
  __esModule: true,
  default: {
    findByPk: (...args: any[]) => mockUploadFindByPk(...args),
    update: (...args: unknown[]) => mockUploadStaticUpdate(...args),
  },
}));

const mockContentSourceFindAll = jest.fn();
const mockContentSourceFindByPk = jest.fn();
const mockContentSourceUpdate = jest.fn().mockImplementation(() => Promise.resolve([1]));

jest.mock('../../../../src/db/models/ContentSource', () => ({
  __esModule: true,
  default: {
    findAll: (...args: any[]) => mockContentSourceFindAll(...args),
    findByPk: (...args: any[]) => mockContentSourceFindByPk(...args),
    update: (...args: unknown[]) => mockContentSourceUpdate(...args),
  },
}));

// -------------------------------------------------------------------
// Helper: build a fake PubSub Message that the subscriber can ack
// -------------------------------------------------------------------
function makeMessage(payload: object): { data: Buffer; ack: jest.Mock } {
  return {
    data: Buffer.from(JSON.stringify(payload)),
    ack: jest.fn(),
  };
}

// -------------------------------------------------------------------
// Helper: make a fake Video row (minimal shape used by updateVideoStatus)
// -------------------------------------------------------------------
function makeFakeVideo(id: string, youtubeId: string) {
  return {
    id,
    youtubeId,
    channelId: 'channel-uuid-1',
    processingProgress: 0,
    processingLastUpdated: null,
    update: mockVideoUpdate,
  };
}

// Transcription API job accounting (T1): loaded lazily by updateVideoStatus.
const mockOnVideoTerminal = jest.fn().mockImplementation(() => Promise.resolve());
jest.mock('../../../../src/services/ingest/ingestJobService', () => ({
  __esModule: true,
  ingestJobService: {
    onVideoTerminal: (...args: unknown[]) => mockOnVideoTerminal(...args),
    videoFailureAttempt: () => Promise.resolve({ attempt: 'current', ingestJobId: 'job-1' }), // #34 R22
  },
}));

// Transcript cache (T2-P3): its terminal hook fails and refunds cache waiters.
const mockCacheOnVideoTerminal = jest.fn().mockImplementation(() => Promise.resolve());
jest.mock('../../../../src/services/transcription/transcriptCacheService', () => ({
  __esModule: true,
  transcriptCacheService: { onVideoTerminal: (...args: unknown[]) => mockCacheOnVideoTerminal(...args) },
}));

// -------------------------------------------------------------------
// Import the class (after all mocks are in place)
// -------------------------------------------------------------------
import { VideoProcStatusSubscriber, resolveVideoOwnerUserId } from '../../../../src/services/processing/videoProcStatusSubscriber';
import { logger } from '../../../../src/config/logger';

// -------------------------------------------------------------------
describe('VideoProcStatusSubscriber — routing guard (18-08)', () => {
  let subscriber: VideoProcStatusSubscriber;

  beforeEach(() => {
    jest.clearAllMocks();

    // By default, Channel lookup returns null (no ownerUserId)
    mockChannelFindByPk.mockImplementation(() => Promise.resolve(null));

    // By default, ContentSource.findAll returns empty list
    mockContentSourceFindAll.mockImplementation(() => Promise.resolve([]));

    subscriber = new VideoProcStatusSubscriber();
  });

  // ----------------------------------------------------------------
  // (a) UUID status message routes via Video.findByPk and updates that row
  // ----------------------------------------------------------------
  it('(a) UUID videoId: routes via Video.findByPk and updates the videos row', async () => {
    const uuid = 'a1b2c3d4-e5f6-7890-abcd-ef1234567890';
    const fakeVideo = makeFakeVideo(uuid, 'yt-abc123');

    mockVideoFindByPk.mockImplementation(() => Promise.resolve(fakeVideo));

    const msg = makeMessage({
      video_id: uuid,
      status: 'processing',
      progress_percent: 42,
      current_stage: 'transcription',
    });

    // Drive through handleMessage (private but accessible via casting)
    await (subscriber as any).handleMessage(msg);

    // Must have called findByPk with the UUID
    expect(mockVideoFindByPk).toHaveBeenCalledWith(uuid);

    // Must have updated the video row, never over a final outcome (issue #19 R2)
    expect(mockVideoStaticUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        processingStatus: 'processing',
        processingProgress: 42,
      }),
      { where: { id: uuid, processingStatus: { [Op.notIn]: ['completed', 'failed'] } } }
    );
    expect(mockVideoUpdate).not.toHaveBeenCalled();

    // Must NOT have called findOne (youtube-id fallback)
    expect(mockVideoFindOne).not.toHaveBeenCalled();

    expect(msg.ack).toHaveBeenCalled();
  });

  // ----------------------------------------------------------------
  // (b) youtube-id-only message DOES NOT call Video.findOne and does NOT
  //     mutate any arbitrary videos row
  // ----------------------------------------------------------------
  it('(b) youtube-id-only videoId: skips Video.findOne, does NOT mutate any videos row', async () => {
    const youtubeId = 'tUoO4ucrNc0'; // not a UUID

    // No ContentSource matches either
    mockContentSourceFindAll.mockImplementation(() => Promise.resolve([]));

    const msg = makeMessage({
      video_id: youtubeId,
      status: 'processing',
      progress_percent: 15,
      current_stage: 'download',
    });

    await (subscriber as any).handleMessage(msg);

    // Must NOT have called Video.findOne({where:{youtubeId}}) — that is the bug path
    expect(mockVideoFindOne).not.toHaveBeenCalled();

    // Must NOT have called Video.findByPk (youtube id is not a UUID)
    expect(mockVideoFindByPk).not.toHaveBeenCalled();

    // Must NOT have updated any video row
    expect(mockVideoUpdate).not.toHaveBeenCalled();

    expect(msg.ack).toHaveBeenCalled();
  });

  // ----------------------------------------------------------------
  // (c) youtube-id-only message WITH a matching ContentSource routes
  //     to the ContentSource path (demo/widget GAP-01 preserved)
  // ----------------------------------------------------------------
  it('(c) youtube-id-only + matching ContentSource: routes to ContentSource path without touching videos', async () => {
    const youtubeId = 'demoVideoYtId';

    const fakeContentSource = {
      id: 'cs-uuid-demo-1',
      widgetId: 'widget-uuid-1',
      sourceType: 'youtube',
      metadata: { youtubeVideoId: youtubeId },
      processingStartedAt: null,
      update: mockContentSourceUpdate,
    };

    mockContentSourceFindAll.mockImplementation(() =>
      Promise.resolve([fakeContentSource])
    );

    const msg = makeMessage({
      video_id: youtubeId,
      status: 'processing',
      progress_percent: 50,
      current_stage: 'transcription',
    });

    await (subscriber as any).handleMessage(msg);

    // Must NOT have touched the videos table
    expect(mockVideoFindOne).not.toHaveBeenCalled();
    expect(mockVideoFindByPk).not.toHaveBeenCalled();
    expect(mockVideoUpdate).not.toHaveBeenCalled();

    // Must have updated the ContentSource row, pinned to the attempt it read (#34 R22)
    expect(mockContentSourceUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        processingStatus: 'processing',
        processingProgress: 50,
      }),
      { where: { id: 'cs-uuid-demo-1', processingStatus: { [Op.in]: ['pending', 'processing'] } } }
    );

    expect(msg.ack).toHaveBeenCalled();
  });
});

describe('VideoProcStatusSubscriber — ingest job accounting hook (T1)', () => {
  let subscriber: VideoProcStatusSubscriber;
  const handle = (msg: unknown) =>
    (subscriber as unknown as { handleMessage(m: unknown): Promise<void> }).handleMessage(msg);
  const uuid = 'b1b2c3d4-e5f6-7890-abcd-ef1234567890';
  const row = (o: Record<string, unknown> = {}) => ({ ...makeFakeVideo(uuid, 'yt-done01'), ...o });
  // The conditional write an ingest video gets: never over an imported ('completed') row.
  const guardedWhere = { where: { id: uuid, processingStatus: { [Op.ne]: 'completed' } } };
  // #34 R22: a final failure ends only an in-flight row.
  const failedWhere = { where: { id: uuid, processingStatus: { [Op.in]: ['pending', 'processing'] }, ingestJobId: 'job-1' } };

  beforeEach(() => {
    jest.clearAllMocks();
    mockChannelFindByPk.mockImplementation(() => Promise.resolve(null));
    mockContentSourceFindAll.mockImplementation(() => Promise.resolve([]));
    mockVideoFindByPk.mockImplementation(() => Promise.resolve(row({ ingestJobId: 'job-1', processingStatus: 'processing' })));
    mockVideoStaticUpdate.mockImplementation(() => Promise.resolve([1]));
    subscriber = new VideoProcStatusSubscriber();
  });

  it('stores a transcriptor completion of an INGEST video as processing, via the guarded write, and does not report it', async () => {
    const msg = makeMessage({ video_id: uuid, status: 'completed', progress_percent: 100, current_stage: 'completed' });

    await handle(msg);

    expect(mockVideoStaticUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ processingStatus: 'processing', processingStage: 'completed' }), guardedWhere);
    expect(mockVideoUpdate).not.toHaveBeenCalled(); // never the unconditional instance write
    expect(mockOnVideoTerminal).not.toHaveBeenCalled();
    expect(msg.ack).toHaveBeenCalled();
  });

  it('labels a stageless transcriptor completion transcription_completed', async () => {
    await handle(makeMessage({ video_id: uuid, status: 'completed', progress_percent: 100 }));
    expect(mockVideoStaticUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ processingStatus: 'processing', processingStage: 'transcription_completed' }), guardedWhere);
  });

  it('when the guarded write matches no row (already imported), it reports nothing and broadcasts nothing', async () => {
    mockVideoStaticUpdate.mockImplementation(() => Promise.resolve([0]));
    const emitted: unknown[] = [];
    subscriber.on('statusUpdate', (payload: unknown) => emitted.push(payload));

    for (const status of ['processing', 'completed', 'failed']) {
      const msg = makeMessage({ video_id: uuid, status, progress_percent: 90, current_stage: 'transcription_completed' });
      await handle(msg);
      expect(msg.ack).toHaveBeenCalled();
    }

    expect(mockOnVideoTerminal).not.toHaveBeenCalled();
    expect(emitted).toHaveLength(0);
  });

  it('reports a transcriptor FAILURE (terminal: the import will never run)', async () => {
    await handle(makeMessage({ video_id: uuid, status: 'failed', progress_percent: 30, current_stage: 'error', error: 'yt-dlp 403' }));
    expect(mockVideoStaticUpdate).toHaveBeenCalledWith(expect.objectContaining({ processingStatus: 'failed' }), failedWhere);
    expect(mockOnVideoTerminal).toHaveBeenCalledWith(uuid, 'failed', 'yt-dlp 403', { refund: true, ingestJobId: 'job-1' });
  });

  it('leaves videos outside an ingest job exactly as before (instance write, completed stored as completed)', async () => {
    mockVideoFindByPk.mockImplementation(() => Promise.resolve(row({ ingestJobId: null })));
    await handle(makeMessage({ video_id: uuid, status: 'completed', progress_percent: 100, current_stage: 'completed' }));
    expect(mockVideoUpdate).toHaveBeenCalledWith(expect.objectContaining({ processingStatus: 'completed' }));
    expect(mockVideoStaticUpdate).not.toHaveBeenCalled();
    expect(mockOnVideoTerminal).not.toHaveBeenCalled();
  });

  it('does not report non-terminal progress', async () => {
    await handle(makeMessage({ video_id: uuid, status: 'processing', progress_percent: 40, current_stage: 'transcription' }));
    expect(mockOnVideoTerminal).not.toHaveBeenCalled();
  });

  it('a failing ingest hook never blocks the update, the broadcast or the ack', async () => {
    mockOnVideoTerminal.mockImplementationOnce(() => Promise.reject(new Error('db down')));
    const emitted: unknown[] = [];
    subscriber.on('statusUpdate', (payload: unknown) => emitted.push(payload));
    const msg = makeMessage({ video_id: uuid, status: 'failed', progress_percent: 10, current_stage: 'error' });

    await handle(msg);

    expect(mockVideoStaticUpdate).toHaveBeenCalled();
    expect(emitted).toHaveLength(1);
    expect(msg.ack).toHaveBeenCalled();
  });
});

describe('VideoProcStatusSubscriber — interim vs final failure (issues #17/#19)', () => {
  let subscriber: VideoProcStatusSubscriber;
  let emitted: Array<Record<string, unknown>>;
  const handle = (msg: unknown) =>
    (subscriber as unknown as { handleMessage(m: unknown): Promise<void> }).handleMessage(msg);
  const uuid = 'c1b2c3d4-e5f6-7890-abcd-ef1234567890';
  const row = (o: Record<string, unknown> = {}) => ({ ...makeFakeVideo(uuid, 'yt-retry1'), ...o });
  const guardedWhere = { where: { id: uuid, processingStatus: { [Op.ne]: 'completed' } } };
  // #34 R22: a final failure ends only an in-flight row.
  const failedWhere = { where: { id: uuid, processingStatus: { [Op.in]: ['pending', 'processing'] }, ingestJobId: 'job-1' } };
  // An interim failure never overwrites a terminal row, ingest or not.
  const interimWhere = { where: { id: uuid, processingStatus: { [Op.notIn]: ['completed', 'failed'] } } };
  const failed = (extra: Record<string, unknown>) => makeMessage({
    video_id: uuid, status: 'failed', progress_percent: 5, current_stage: 'error', error: 'yt-dlp timed out', ...extra
  });

  beforeEach(() => {
    jest.clearAllMocks();
    mockChannelFindByPk.mockImplementation(() => Promise.resolve(null));
    mockContentSourceFindAll.mockImplementation(() => Promise.resolve([]));
    mockVideoFindByPk.mockImplementation(() => Promise.resolve(row({ ingestJobId: 'job-1', processingStatus: 'processing' })));
    mockVideoStaticUpdate.mockImplementation(() => Promise.resolve([1]));
    subscriber = new VideoProcStatusSubscriber();
    emitted = [];
    subscriber.on('statusUpdate', (payload: Record<string, unknown>) => emitted.push(payload));
  });

  it('an interim failure (final: false) keeps an ingest video processing at stage retrying, with no terminal hook', async () => {
    const msg = failed({ final: false, attempt: 1, max_attempts: 5 });

    await handle(msg);

    expect(mockVideoStaticUpdate).toHaveBeenCalledTimes(1);
    expect(mockVideoStaticUpdate).toHaveBeenCalledWith({
      processingStatus: 'processing',
      processingProgress: 5,
      processingError: 'yt-dlp timed out',
      processingStage: 'retrying',
      processingLastUpdated: expect.any(Date),
    }, interimWhere);
    expect(mockOnVideoTerminal).not.toHaveBeenCalled();
    expect(mockCacheOnVideoTerminal).not.toHaveBeenCalled();
    expect(emitted).toHaveLength(1);
    expect(emitted[0]).toMatchObject({
      databaseId: uuid, processingStatus: 'processing', processingStage: 'retrying', processingError: 'yt-dlp timed out'
    });
    expect(msg.ack).toHaveBeenCalled();
  });

  it('a final failure (final: true) is terminal exactly as before: failed, both hooks, broadcast failed', async () => {
    await handle(failed({ final: true, attempt: 5, max_attempts: 5 }));

    expect(mockVideoStaticUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ processingStatus: 'failed', processingStage: 'error' }), failedWhere);
    expect(mockOnVideoTerminal).toHaveBeenCalledWith(uuid, 'failed', 'yt-dlp timed out', { refund: true, ingestJobId: 'job-1' });
    expect(mockCacheOnVideoTerminal).toHaveBeenCalledWith(uuid, 'failed', 'yt-dlp timed out');
    expect(emitted[0]).toMatchObject({ processingStatus: 'failed', processingStage: 'error' });
  });

  it('a failure without the final field (an old worker) is final', async () => {
    await handle(failed({}));

    expect(mockVideoStaticUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ processingStatus: 'failed', processingStage: 'error' }), failedWhere);
    expect(mockOnVideoTerminal).toHaveBeenCalledWith(uuid, 'failed', 'yt-dlp timed out', { refund: true, ingestJobId: 'job-1' });
    expect(mockCacheOnVideoTerminal).toHaveBeenCalledWith(uuid, 'failed', 'yt-dlp timed out');
  });

  it('an interim failure of a video outside an ingest job is not terminal either, and is guarded the same way', async () => {
    mockVideoFindByPk.mockImplementation(() => Promise.resolve(row({ ingestJobId: null })));

    await handle(failed({ final: false }));

    expect(mockVideoStaticUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ processingStatus: 'processing', processingStage: 'retrying', processingError: 'yt-dlp timed out' }),
      interimWhere);
    expect(mockVideoUpdate).not.toHaveBeenCalled(); // never the unconditional instance write
    expect(mockOnVideoTerminal).not.toHaveBeenCalled();
    expect(mockCacheOnVideoTerminal).not.toHaveBeenCalled();
    expect(emitted[0]).toMatchObject({ processingStatus: 'processing', processingStage: 'retrying' });
  });

  it.each([
    ['started', 'job-1'],
    ['processing', 'job-1'],
    ['started', null],
    ['processing', null],
  ])('R2: a %s progress write (ingest job %s) never overwrites a final outcome', async (status, ingestJobId) => {
    mockVideoFindByPk.mockImplementation(() => Promise.resolve(row({ ingestJobId, processingStatus: 'failed' })));
    mockVideoStaticUpdate.mockImplementation(() => Promise.resolve([0]));
    const msg = makeMessage({ video_id: uuid, status, progress_percent: 20, current_stage: 'download' });

    await handle(msg);

    expect(mockVideoStaticUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ processingStatus: 'processing', processingStage: 'download' }), interimWhere);
    expect(mockVideoUpdate).not.toHaveBeenCalled();
    expect(mockOnVideoTerminal).not.toHaveBeenCalled();
    expect(emitted).toHaveLength(0);
    expect(msg.ack).toHaveBeenCalled();
  });

  it('R2 leaves the transcriptor completed write as it was (ingest: guarded <> completed, so R1 still lands)', async () => {
    mockVideoFindByPk.mockImplementation(() => Promise.resolve(row({ ingestJobId: 'job-1', processingStatus: 'failed' })));

    await handle(makeMessage({ video_id: uuid, status: 'completed', progress_percent: 100, current_stage: 'completed' }));

    expect(mockVideoStaticUpdate).toHaveBeenCalledWith(expect.anything(), guardedWhere);
  });

  it.each([
    ['ingest', 'job-1'],
    ['non-ingest', null],
  ])('an interim failure that matches no row (%s video already final) writes, reports and broadcasts nothing', async (_kind, ingestJobId) => {
    mockVideoFindByPk.mockImplementation(() => Promise.resolve(row({ ingestJobId, processingStatus: 'failed' })));
    mockVideoStaticUpdate.mockImplementation(() => Promise.resolve([0]));
    const msg = failed({ final: false });

    await handle(msg);

    expect(mockVideoStaticUpdate).toHaveBeenCalledWith(expect.anything(), interimWhere);
    expect(mockVideoUpdate).not.toHaveBeenCalled();
    expect(mockOnVideoTerminal).not.toHaveBeenCalled();
    expect(mockCacheOnVideoTerminal).not.toHaveBeenCalled();
    expect(emitted).toHaveLength(0);
    expect(msg.ack).toHaveBeenCalled();
  });

  it('final: false on a non-failure status changes nothing', async () => {
    await handle(makeMessage({ video_id: uuid, status: 'processing', progress_percent: 40, current_stage: 'transcription', final: false }));

    expect(mockVideoStaticUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ processingStatus: 'processing', processingStage: 'transcription' }), interimWhere);
    expect(mockOnVideoTerminal).not.toHaveBeenCalled();
  });

  it('R1: a transcriptor success after a final failure goes through and warns with the video and job ids', async () => {
    mockVideoFindByPk.mockImplementation(() => Promise.resolve(row({ ingestJobId: 'job-1', processingStatus: 'failed' })));

    await handle(makeMessage({ video_id: uuid, status: 'completed', progress_percent: 100, current_stage: 'completed' }));

    expect(mockVideoStaticUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ processingStatus: 'processing', processingStage: 'completed' }), guardedWhere);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining(`video ${uuid}, ingest job job-1`));
    expect(mockOnVideoTerminal).not.toHaveBeenCalled();
  });

  it('no R1 warning for an ordinary success', async () => {
    await handle(makeMessage({ video_id: uuid, status: 'completed', progress_percent: 100, current_stage: 'completed' }));

    expect(logger.warn).not.toHaveBeenCalledWith(expect.stringContaining('Late success'));
  });
});

// -------------------------------------------------------------------
describe('VideoProcStatusSubscriber — every emit carries its owner (issue #6)', () => {
  let subscriber: VideoProcStatusSubscriber;
  let emitted: Array<{ event: string; payload: unknown }>;
  const handleMessage = (message: unknown) =>
    (subscriber as unknown as { handleMessage(m: unknown): Promise<void> }).handleMessage(message);

  beforeEach(() => {
    jest.clearAllMocks();
    mockChannelFindByPk.mockImplementation(() => Promise.resolve(null));
    mockContentSourceFindAll.mockImplementation(() => Promise.resolve([]));
    subscriber = new VideoProcStatusSubscriber();
    emitted = [];
    for (const event of ['statusUpdate', 'uploadStatusUpdate', 'contentSourceStatusUpdate']) {
      subscriber.on(event, (payload) => emitted.push({ event, payload }));
    }
  });

  it('uploadStatusUpdate carries upload.userId', async () => {
    mockUploadFindByPk.mockImplementation(() => Promise.resolve({ id: 'up-1', userId: 'user-A', update: jest.fn().mockImplementation(() => Promise.resolve()) }));

    await handleMessage(makeMessage({ type: 'document', upload_id: 'up-1', stage: 'chunking', progress: 30 }));

    expect(emitted).toEqual([{ event: 'uploadStatusUpdate', payload: expect.objectContaining({ uploadId: 'up-1', ownerUserId: 'user-A' }) }]);
  });

  it('a widget_content status carries the stored ContentSource.userId, not the message user_id', async () => {
    mockContentSourceFindByPk.mockImplementation(() => Promise.resolve({
      id: 'cs-1', widgetId: 'w-1', userId: 'user-A', processingStartedAt: null, update: mockContentSourceUpdate,
    }));

    await handleMessage(makeMessage({
      type: 'widget_content', content_source_id: 'cs-1', widget_id: 'w-1', user_id: 'user-B',
      source_type: 'url', status: 'processing', progress: 20, stage: 'scraping',
    }));

    expect(emitted).toEqual([{ event: 'contentSourceStatusUpdate', payload: expect.objectContaining({ contentSourceId: 'cs-1', ownerUserId: 'user-A' }) }]);
  });

  it('a video-path ContentSource status carries ContentSource.userId', async () => {
    mockContentSourceFindAll.mockImplementation(() => Promise.resolve([{
      id: 'cs-2', widgetId: 'w-2', userId: 'user-A', sourceType: 'youtube',
      metadata: { youtubeVideoId: 'demoVideoYtId' }, processingStartedAt: null, update: mockContentSourceUpdate,
    }]));

    await handleMessage(makeMessage({ video_id: 'demoVideoYtId', status: 'processing', progress_percent: 50 }));

    expect(emitted).toEqual([{ event: 'contentSourceStatusUpdate', payload: expect.objectContaining({ contentSourceId: 'cs-2', ownerUserId: 'user-A' }) }]);
  });

  it('the video statusUpdate still carries the channel owner, through the shared resolver', async () => {
    const uuid = 'a1b2c3d4-e5f6-7890-abcd-ef1234567890';
    mockVideoFindByPk.mockImplementation(() => Promise.resolve(makeFakeVideo(uuid, 'yt-abc123')));
    mockChannelFindByPk.mockImplementation(() => Promise.resolve({ userId: 'user-A' }));

    await handleMessage(makeMessage({ video_id: uuid, status: 'processing', progress_percent: 42 }));

    expect(mockChannelFindByPk).toHaveBeenCalledWith('channel-uuid-1', { attributes: ['userId'] });
    expect(emitted).toEqual([{ event: 'statusUpdate', payload: expect.objectContaining({ databaseId: uuid, ownerUserId: 'user-A' }) }]);
  });
});

describe('resolveVideoOwnerUserId (issue #6 D3)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('returns the channel owner', async () => {
    mockChannelFindByPk.mockImplementation(() => Promise.resolve({ userId: 'user-A' }));
    await expect(resolveVideoOwnerUserId({ id: 'v-1', channelId: 'ch-1' })).resolves.toBe('user-A');
    expect(mockChannelFindByPk).toHaveBeenCalledWith('ch-1', { attributes: ['userId'] });
  });

  it('returns null and warns on a missing channel', async () => {
    mockChannelFindByPk.mockImplementation(() => Promise.resolve(null));
    await expect(resolveVideoOwnerUserId({ id: 'v-1', channelId: 'ch-1' })).resolves.toBeNull();
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('Could not resolve ownerUserId for video v-1'));
  });

  it('returns null without a lookup when the video has no channel', async () => {
    await expect(resolveVideoOwnerUserId({ id: 'v-1', channelId: null })).resolves.toBeNull();
    expect(mockChannelFindByPk).not.toHaveBeenCalled();
  });

  it('returns null and warns when the lookup fails', async () => {
    mockChannelFindByPk.mockImplementation(() => Promise.reject(new Error('db down')));
    await expect(resolveVideoOwnerUserId({ id: 'v-1', channelId: 'ch-1' })).resolves.toBeNull();
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('Error resolving ownerUserId for video v-1: db down'));
  });
});

// OBSERVABILITY R5: one structured warn line per final video failure
describe('VideoProcStatusSubscriber — video_failed log line', () => {
  let subscriber: VideoProcStatusSubscriber;
  const handle = (msg: unknown) =>
    (subscriber as unknown as { handleMessage(m: unknown): Promise<void> }).handleMessage(msg);
  const uuid = 'd1b2c3d4-e5f6-7890-abcd-ef1234567890';
  const row = (o: Record<string, unknown> = {}) => ({ ...makeFakeVideo(uuid, 'yt-fail001'), ...o });
  const failedLines = () => (logger.warn as jest.Mock).mock.calls.filter(([name]) => name === 'video_failed').map(([, f]) => f);

  beforeEach(() => {
    jest.clearAllMocks();
    mockChannelFindByPk.mockImplementation(() => Promise.resolve(null));
    mockContentSourceFindAll.mockImplementation(() => Promise.resolve([]));
    mockVideoFindByPk.mockImplementation(() => Promise.resolve(row({ ingestJobId: 'job-1', processingStatus: 'processing' })));
    mockVideoStaticUpdate.mockImplementation(() => Promise.resolve([1]));
    subscriber = new VideoProcStatusSubscriber();
  });

  it('a final failure logs video_failed with the video, its YouTube id, the job and the first line of the error', async () => {
    await handle(makeMessage({ video_id: uuid, status: 'failed', progress_percent: 5, current_stage: 'error', final: true,
      error: 'ERROR: [youtube] yt-fail001: The page needs to be reloaded.\nTraceback (most recent call last):' }));
    expect(failedLines()).toEqual([{ event: 'video_failed', videoId: uuid, youtubeId: 'yt-fail001', jobId: 'job-1',
      error: 'ERROR: [youtube] yt-fail001: The page needs to be reloaded.' }]);
  });

  it('a video outside an ingest job logs jobId null; a long error is capped', async () => {
    mockVideoFindByPk.mockImplementation(() => Promise.resolve(row({ ingestJobId: null })));
    await handle(makeMessage({ video_id: uuid, status: 'failed', progress_percent: 5, final: true, error: 'x'.repeat(400) }));
    const [line] = failedLines() as Array<{ jobId: unknown; error: string }>;
    expect(line.jobId).toBeNull();
    expect(line.error).toHaveLength(301);
  });

  it.each([
    ['an interim failure', { status: 'failed', final: false, error: 'retry me' }],
    ['progress', { status: 'processing', progress_percent: 40 }],
    ['a completion', { status: 'completed', progress_percent: 100 }],
  ])('%s logs no video_failed', async (_name, extra) => {
    await handle(makeMessage({ video_id: uuid, ...extra }));
    expect(failedLines()).toEqual([]);
  });

  it('a failure the guarded write ignores (row already final) logs nothing', async () => {
    mockVideoStaticUpdate.mockImplementation(() => Promise.resolve([0]));
    await handle(makeMessage({ video_id: uuid, status: 'failed', final: true, error: 'late' }));
    expect(failedLines()).toEqual([]);
  });
});
