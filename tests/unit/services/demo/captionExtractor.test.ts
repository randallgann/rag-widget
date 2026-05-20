/**
 * captionExtractor.test.ts
 * Owner: 17-03 / Wave 2
 *
 * Tests for extractCaptions (SSRF guard, auto-captions detection, VTT parse)
 * and the internal parseVttToText helper (exercised via extractCaptions).
 */

import { describe, it, expect, beforeAll, beforeEach, jest } from '@jest/globals';

jest.mock('youtube-dl-exec', () => ({
  __esModule: true,
  default: jest.fn(),
}));

jest.mock('fs', () => {
  const actual = jest.requireActual('fs') as typeof import('fs');
  return {
    ...actual,
    mkdtempSync: jest.fn(),
    readdirSync: jest.fn(),
    readFileSync: jest.fn(),
    rmSync: jest.fn(),
  };
});

import youtubeDlExec from 'youtube-dl-exec';
import * as fs from 'fs';

const youtubeDlMock = youtubeDlExec as jest.MockedFunction<typeof youtubeDlExec>;
const mkdtempSyncMock = fs.mkdtempSync as jest.MockedFunction<typeof fs.mkdtempSync>;
const readdirSyncMock = fs.readdirSync as jest.MockedFunction<typeof fs.readdirSync>;
const readFileSyncMock = fs.readFileSync as jest.MockedFunction<typeof fs.readFileSync>;
const rmSyncMock = fs.rmSync as jest.MockedFunction<typeof fs.rmSync>;

// Dynamic import so mocks are resolved before module load
let extractCaptions: (url: string) => Promise<string | null>;

beforeAll(async () => {
  const mod = await import('../../../../src/services/demo/captionExtractor');
  extractCaptions = mod.extractCaptions;
});

const SAMPLE_VTT = `WEBVTT

1
00:00:00.000 --> 00:00:03.000
Hello, welcome to the channel.

2
00:00:03.000 --> 00:00:06.000
>>> Hello, welcome to the channel.

3
00:00:06.000 --> 00:00:09.000
<c.colorCCCCCC>Today we will talk about</c.colorCCCCCC>

4
00:00:09.000 --> 00:00:12.000
TypeScript and Node.js.
`;

describe('captionExtractor', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mkdtempSyncMock.mockReturnValue('/tmp/demo-captions-test');
    rmSyncMock.mockReturnValue(undefined as any);
  });

  describe('extractCaptions', () => {
    it('returns plain text string for a YouTube video that has auto-captions', async () => {
      // Arrange
      youtubeDlMock
        .mockResolvedValueOnce({
          automatic_captions: { en: [{ url: 'http://example.com/caps', ext: 'vtt' }] },
        } as any)
        .mockResolvedValueOnce({} as any); // second call: download VTT

      readdirSyncMock.mockReturnValue(['abc.en.vtt'] as any);
      readFileSyncMock.mockReturnValue(SAMPLE_VTT as any);

      // Act
      const result = await extractCaptions('https://www.youtube.com/watch?v=abc123');

      // Assert
      expect(result).not.toBeNull();
      expect(typeof result).toBe('string');
      expect((result as string).length).toBeGreaterThan(0);
      expect(result).toContain('Hello');
    });

    it('returns null for a YouTube video that has no auto-captions', async () => {
      // Arrange: automatic_captions is empty object
      youtubeDlMock.mockResolvedValueOnce({
        automatic_captions: {},
      } as any);

      // Act
      const result = await extractCaptions('https://www.youtube.com/watch?v=nocaps');

      // Assert
      expect(result).toBeNull();
      // yt-dlp should only have been called once (info check only, NOT VTT download)
      expect(youtubeDlMock).toHaveBeenCalledTimes(1);
    });

    it('throws AppError 400 for an invalid URL (not youtube.com / youtu.be)', async () => {
      // Act / Assert
      await expect(
        extractCaptions('not-a-valid-url')
      ).rejects.toMatchObject({ statusCode: 400 });

      // yt-dlp must NOT have been called
      expect(youtubeDlMock).toHaveBeenCalledTimes(0);
    });

    it('throws AppError 400 for an SSRF attempt (non-YouTube hostname)', async () => {
      // Act / Assert: internal metadata service URL is SSRF-class
      await expect(
        extractCaptions('http://169.254.169.254/latest/meta-data/')
      ).rejects.toMatchObject({ statusCode: 400 });

      // yt-dlp must NOT have been called
      expect(youtubeDlMock).toHaveBeenCalledTimes(0);
    });

    it('throws AppError 400 for a valid URL but non-YouTube domain', async () => {
      await expect(
        extractCaptions('https://example.com/watch?v=abc')
      ).rejects.toMatchObject({ statusCode: 400 });

      expect(youtubeDlMock).toHaveBeenCalledTimes(0);
    });

    // ---- CR-03: Canonical URL and broadened allowlist ----

    it('CR-03: accepts m.youtube.com (mobile share link) as a valid YouTube host', async () => {
      youtubeDlMock
        .mockResolvedValueOnce({
          automatic_captions: { en: [{ url: 'http://example.com/caps', ext: 'vtt' }] },
        } as any)
        .mockResolvedValueOnce({} as any);
      readdirSyncMock.mockReturnValue(['abc.en.vtt'] as any);
      readFileSyncMock.mockReturnValue(SAMPLE_VTT as any);

      // Should not throw — m.youtube.com is in the allowlist
      const result = await extractCaptions('https://m.youtube.com/watch?v=abc123');
      expect(result).not.toBeNull();
    });

    it('CR-03: accepts music.youtube.com as a valid YouTube host', async () => {
      youtubeDlMock
        .mockResolvedValueOnce({
          automatic_captions: { en: [{ url: 'http://example.com/caps', ext: 'vtt' }] },
        } as any)
        .mockResolvedValueOnce({} as any);
      readdirSyncMock.mockReturnValue(['abc.en.vtt'] as any);
      readFileSyncMock.mockReturnValue(SAMPLE_VTT as any);

      const result = await extractCaptions('https://music.youtube.com/watch?v=abc123');
      expect(result).not.toBeNull();
    });

    it('CR-03: passes canonical https://www.youtube.com/watch?v=<id> URL to yt-dlp, not the raw user URL', async () => {
      // User provides an m.youtube.com URL — yt-dlp must receive the canonical www. URL
      youtubeDlMock
        .mockResolvedValueOnce({
          automatic_captions: { en: [{ url: 'http://example.com/caps', ext: 'vtt' }] },
        } as any)
        .mockResolvedValueOnce({} as any);
      readdirSyncMock.mockReturnValue(['abc.en.vtt'] as any);
      readFileSyncMock.mockReturnValue(SAMPLE_VTT as any);

      await extractCaptions('https://m.youtube.com/watch?v=abc123');

      // Both yt-dlp calls must use the canonical URL, not the original m.youtube.com URL
      expect(youtubeDlMock).toHaveBeenCalledTimes(2);
      expect(youtubeDlMock.mock.calls[0][0]).toBe('https://www.youtube.com/watch?v=abc123');
      expect(youtubeDlMock.mock.calls[1][0]).toBe('https://www.youtube.com/watch?v=abc123');
    });

    it('CR-03: passes canonical URL for youtu.be short links too', async () => {
      youtubeDlMock
        .mockResolvedValueOnce({
          automatic_captions: { en: [{ url: 'http://example.com/caps', ext: 'vtt' }] },
        } as any)
        .mockResolvedValueOnce({} as any);
      readdirSyncMock.mockReturnValue(['abc.en.vtt'] as any);
      readFileSyncMock.mockReturnValue(SAMPLE_VTT as any);

      await extractCaptions('https://youtu.be/abc123');

      // Both calls must use canonical URL reconstructed from the video id
      expect(youtubeDlMock.mock.calls[0][0]).toBe('https://www.youtube.com/watch?v=abc123');
      expect(youtubeDlMock.mock.calls[1][0]).toBe('https://www.youtube.com/watch?v=abc123');
    });

    it('CR-03: throws AppError 400 when video ID cannot be extracted from URL', async () => {
      // A bare youtube.com URL with no v= param has no extractable video ID
      await expect(
        extractCaptions('https://www.youtube.com/')
      ).rejects.toMatchObject({ statusCode: 400 });

      expect(youtubeDlMock).toHaveBeenCalledTimes(0);
    });

    it('cleans up temp dir in finally block even when yt-dlp throws', async () => {
      // Arrange: make info call throw
      youtubeDlMock.mockRejectedValueOnce(new Error('yt-dlp failed'));

      // Act / Assert
      await expect(
        extractCaptions('https://www.youtube.com/watch?v=error')
      ).rejects.toThrow();

      // Temp dir must still be cleaned up
      expect(rmSyncMock).toHaveBeenCalledWith('/tmp/demo-captions-test', { recursive: true, force: true });
    });

    it('returns null when automatic_captions key is absent', async () => {
      // Arrange: no automatic_captions key at all
      youtubeDlMock.mockResolvedValueOnce({} as any);

      const result = await extractCaptions('https://www.youtube.com/watch?v=abc');

      expect(result).toBeNull();
      expect(youtubeDlMock).toHaveBeenCalledTimes(1);
    });
  });

  describe('parseVttToText (exercised via extractCaptions with VTT mock)', () => {
    beforeEach(() => {
      youtubeDlMock
        .mockResolvedValueOnce({
          automatic_captions: { en: [{ url: 'http://example.com/caps', ext: 'vtt' }] },
        } as any)
        .mockResolvedValueOnce({} as any);
      readdirSyncMock.mockReturnValue(['video.en.vtt'] as any);
    });

    it('strips WEBVTT header line from output', async () => {
      readFileSyncMock.mockReturnValue('WEBVTT\n\nHello world.' as any);

      const result = await extractCaptions('https://www.youtube.com/watch?v=abc');
      expect(result).not.toContain('WEBVTT');
    });

    it('strips timestamp cue lines (HH:MM:SS.mmm --> HH:MM:SS.mmm)', async () => {
      readFileSyncMock.mockReturnValue(
        'WEBVTT\n\n00:00:00.000 --> 00:00:03.000\nHello world.' as any
      );

      const result = await extractCaptions('https://www.youtube.com/watch?v=abc');
      expect(result).not.toMatch(/\d{2}:\d{2}:\d{2}\.\d{3}/);
    });

    it('strips >>> dedup artifacts (yt-dlp issue #14530)', async () => {
      readFileSyncMock.mockReturnValue(
        'WEBVTT\n\nSome text.\n>>> Some text.' as any
      );

      const result = await extractCaptions('https://www.youtube.com/watch?v=abc');
      expect(result).not.toContain('>>>');
    });

    it('strips inline HTML tags from cue text', async () => {
      readFileSyncMock.mockReturnValue(
        'WEBVTT\n\n<c.colorCCCCCC>Hello world.</c.colorCCCCCC>' as any
      );

      const result = await extractCaptions('https://www.youtube.com/watch?v=abc');
      expect(result).not.toMatch(/<[^>]+>/);
    });

    it('collapses multiple blank lines into a single newline', async () => {
      readFileSyncMock.mockReturnValue(
        'WEBVTT\n\n\n\nFirst line.\n\n\n\nSecond line.' as any
      );

      const result = await extractCaptions('https://www.youtube.com/watch?v=abc');
      expect(result).not.toMatch(/\n{3,}/);
    });
  });
});
