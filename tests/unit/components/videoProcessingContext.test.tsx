import { describe, it, expect, beforeEach, jest } from '@jest/globals';
import React from 'react';
import { render, act } from '@testing-library/react';

import {
  VideoProcessingProvider,
  useVideoProcessing,
  StatusChangeEvent,
} from '../../../src/contexts/VideoProcessingContext';

/**
 * Regression: the completed/failed branch of updateProcessingStatus sat after two
 * early returns, so it never ran. onStatusChange never fired and the channel detail
 * table row stayed "processing" until a manual refresh, even though the completion
 * message reached the browser.
 */

// The provider may open a status WebSocket; keep it inert.
class FakeWebSocket {
  static OPEN = 1;
  readyState = 0;
  onopen: any = null;
  onmessage: any = null;
  onclose: any = null;
  onerror: any = null;
  addEventListener() {}
  removeEventListener() {}
  send() {}
  close() {}
}

type Ctx = ReturnType<typeof useVideoProcessing>;

function renderWithProvider(accessToken: string | null = null): { ctx: () => Ctx } {
  let latest: Ctx | null = null;
  const Probe = () => {
    latest = useVideoProcessing();
    return null;
  };
  render(
    <VideoProcessingProvider accessToken={accessToken}>
      <Probe />
    </VideoProcessingProvider>
  );
  return { ctx: () => latest as unknown as Ctx };
}

const DB_ID = '3546e5da-b70d-4c15-bd3d-6bf04ed7ca1e';
const YT_ID = 'COJAZQM1aeQ';

describe('VideoProcessingContext — terminal status handling', () => {
  beforeEach(() => {
    (globalThis as any).WebSocket = FakeWebSocket;
    (globalThis as any).fetch = jest.fn(() => Promise.resolve({ ok: true, text: () => Promise.resolve('') }));
    localStorage.clear();
  });

  function registerProcessing(ctx: () => Ctx) {
    act(() => {
      ctx().registerProcessingVideo(DB_ID, {
        videoId: DB_ID,
        processingStatus: 'processing',
        processingProgress: 35,
        processingLastUpdated: new Date(),
      } as any);
    });
  }

  it('fires onStatusChange and marks the row completed when the completion message arrives', () => {
    const { ctx } = renderWithProvider();
    registerProcessing(ctx);

    const events: StatusChangeEvent[] = [];
    act(() => {
      ctx().onStatusChange((e) => events.push(e));
    });

    // Completion as broadcast by the server: videoId is the YouTube id, databaseId the UUID
    act(() => {
      ctx().updateProcessingStatus(YT_ID, {
        databaseId: DB_ID,
        youtubeId: YT_ID,
        processingStatus: 'completed',
        processingProgress: 100,
      });
    });

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ videoId: DB_ID, oldStatus: 'processing', newStatus: 'completed' });
    expect(ctx().processingVideos[DB_ID].processingStatus).toBe('completed');
    expect(ctx().processingVideos[DB_ID].processingProgress).toBe(100);
  });

  it('ignores a late out-of-order progress update after completion', () => {
    const { ctx } = renderWithProvider();
    registerProcessing(ctx);

    act(() => {
      ctx().updateProcessingStatus(YT_ID, { databaseId: DB_ID, processingStatus: 'completed', processingProgress: 100 });
    });
    // Pub/Sub delivered a stale progress message after the completion
    act(() => {
      ctx().updateProcessingStatus(YT_ID, { databaseId: DB_ID, processingStatus: 'processing', processingProgress: 90 });
    });

    expect(ctx().processingVideos[DB_ID].processingStatus).toBe('completed');
    expect(ctx().processingVideos[DB_ID].processingProgress).toBe(100);
  });

  it('deselects the completed video with the Bearer token (the route rejects cookie-only calls)', () => {
    const { ctx } = renderWithProvider('test-access-token');
    registerProcessing(ctx);

    act(() => {
      ctx().updateProcessingStatus(YT_ID, { databaseId: DB_ID, processingStatus: 'completed', processingProgress: 100 });
    });

    const fetchMock = (globalThis as any).fetch as jest.Mock<any>;
    const selectCall = fetchMock.mock.calls.find((c: any[]) => String(c[0]).endsWith(`/api/videos/${DB_ID}/select`));
    expect(selectCall).toBeDefined();
    expect((selectCall as any[])[1].headers.Authorization).toBe('Bearer test-access-token');
  });

  it('still applies normal progress updates while processing', () => {
    const { ctx } = renderWithProvider();
    registerProcessing(ctx);

    act(() => {
      ctx().updateProcessingStatus(YT_ID, { databaseId: DB_ID, processingStatus: 'processing', processingProgress: 60 });
    });

    expect(ctx().processingVideos[DB_ID].processingProgress).toBe(60);
  });
});
