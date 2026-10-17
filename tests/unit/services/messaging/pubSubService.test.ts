import { describe, it, expect, jest, beforeEach } from '@jest/globals';

/** T2-P2: the worker request carries quality/language only when the caller provides them. */

const mockPublishMessage = jest.fn<(...args: unknown[]) => Promise<string>>();
jest.mock('@google-cloud/pubsub', () => ({
  PubSub: jest.fn().mockImplementation(() => ({
    topic: () => ({ publishMessage: (...a: unknown[]) => mockPublishMessage(...a) }),
  })),
}));
jest.mock('../../../../src/config/environment', () => ({
  __esModule: true,
  config: {
    gcp: {
      projectId: 'test-project',
      pubsub: { videoProcessingTopic: 'video-processing-requests' },
      secretManager: { enabled: false },
      storage: { bucket: 'processed' },
    },
  },
}));
jest.mock('../../../../src/config/logger', () => ({
  __esModule: true,
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.mock('../../../../src/services/gcp/secretManagerService', () => ({ __esModule: true, secretManagerService: {} }));

import { PubSubService } from '../../../../src/services/messaging/pubSubService';

const base = {
  video: { id: 'vid-1', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', title: 'T', duration: 'PT3M' },
  channel: { id: 'chan-1', name: 'Chan' },
  user: { id: 'user-1' },
  model_type: 'openai',
};

async function publish(extra: Record<string, unknown>) {
  await new PubSubService().publishVideoProcessingMessage({ ...base, ...extra });
  const arg = mockPublishMessage.mock.calls[mockPublishMessage.mock.calls.length - 1][0] as { data: Buffer };
  return JSON.parse(arg.data.toString()) as Record<string, unknown>;
}

beforeEach(() => {
  jest.clearAllMocks();
  mockPublishMessage.mockResolvedValue('m-1');
});

describe('publishVideoProcessingMessage', () => {
  it('includes quality and language when provided', async () => {
    const msg = await publish({ quality: 'whisper', language: 'es' });
    expect(msg).toMatchObject({ quality: 'whisper', language: 'es', model_type: 'openai' });
  });

  it('omits both keys when absent or undefined (legacy shape)', async () => {
    for (const extra of [{}, { quality: undefined, language: undefined }]) {
      const msg = await publish(extra);
      expect('quality' in msg).toBe(false);
      expect('language' in msg).toBe(false);
    }
  });

  it('keeps the rest of the request unchanged', async () => {
    const msg = await publish({ quality: 'standard' });
    expect(msg).toMatchObject({
      video: base.video, channel: base.channel, user: base.user, model_type: 'openai',
      correlation: { video_id: 'vid-1', job_id: msg.jobId },
      storage: { outputBucket: 'processed', outputPrefix: 'channels/chan-1/videos/vid-1/' },
    });
    expect('language' in msg).toBe(false);
  });
});
