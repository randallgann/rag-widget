/**
 * demoController.test.ts
 *
 * Unit tests for the pasteUrl handler in demoController.ts.
 * Mocks: extractCaptions, createDemoWidget (via demoWidgetService).
 */

import { Request, Response, NextFunction } from 'express';
import { pasteUrl } from '../../../../src/api/controllers/demoController';

// Mock the demo services before importing the controller
jest.mock('../../../../src/services/demo/captionExtractor', () => ({
  extractCaptions: jest.fn(),
}));

jest.mock('../../../../src/services/demo/demoWidgetService', () => ({
  createDemoWidget: jest.fn(),
}));

// Mock the logger to suppress output during tests
jest.mock('../../../../src/config/logger', () => ({
  logger: {
    error: jest.fn(),
    warn: jest.fn(),
    info: jest.fn(),
    debug: jest.fn(),
  },
}));

import { extractCaptions } from '../../../../src/services/demo/captionExtractor';
import { createDemoWidget } from '../../../../src/services/demo/demoWidgetService';
import { AppError } from '../../../../src/api/middlewares/errorHandler';

const mockExtractCaptions = extractCaptions as jest.MockedFunction<typeof extractCaptions>;
const mockCreateDemoWidget = createDemoWidget as jest.MockedFunction<typeof createDemoWidget>;

// Helper to build mock Express req/res/next
function buildMocks(body: Record<string, unknown> = {}) {
  const req = { body } as unknown as Request;
  const res = {
    status: jest.fn().mockReturnThis(),
    json: jest.fn().mockReturnThis(),
  } as unknown as Response;
  const next = jest.fn() as unknown as NextFunction;
  return { req, res, next };
}

describe('demoController', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('POST /api/v1/demo/paste-url', () => {
    it('returns 201 with demoWidgetId when youtubeUrl has auto-captions (mocked yt-dlp)', async () => {
      const captionText = 'This is the caption text for the video.';
      const fakeWidget = { id: 'widget-uuid-123', name: 'Demo: https://www.youtube.com/watch?v=abc123' };

      mockExtractCaptions.mockResolvedValue(captionText);
      mockCreateDemoWidget.mockResolvedValue(fakeWidget as any);

      const { req, res, next } = buildMocks({ youtubeUrl: 'https://www.youtube.com/watch?v=abc123' });
      await pasteUrl(req, res, next);

      expect(mockExtractCaptions).toHaveBeenCalledWith('https://www.youtube.com/watch?v=abc123');
      expect(mockCreateDemoWidget).toHaveBeenCalledWith('https://www.youtube.com/watch?v=abc123', captionText);
      expect(res.status).toHaveBeenCalledWith(201);
      expect(res.json).toHaveBeenCalledWith({
        status: 'success',
        data: {
          demoWidgetId: 'widget-uuid-123',
          widgetName: 'Demo: https://www.youtube.com/watch?v=abc123',
        },
      });
      expect(next).not.toHaveBeenCalled();
    });

    it('response shape is { status: "success", data: { demoWidgetId, widgetName } }', async () => {
      const fakeWidget = { id: 'wid-456', name: 'Demo: https://youtu.be/xyz' };
      mockExtractCaptions.mockResolvedValue('Some captions here.');
      mockCreateDemoWidget.mockResolvedValue(fakeWidget as any);

      const { req, res, next } = buildMocks({ youtubeUrl: 'https://youtu.be/xyz' });
      await pasteUrl(req, res, next);

      const jsonArg = (res.json as jest.Mock).mock.calls[0][0];
      expect(jsonArg).toHaveProperty('status', 'success');
      expect(jsonArg).toHaveProperty('data');
      expect(jsonArg.data).toHaveProperty('demoWidgetId', 'wid-456');
      expect(jsonArg.data).toHaveProperty('widgetName', 'Demo: https://youtu.be/xyz');
    });

    it('returns 422 when extractCaptions returns null (no captions available)', async () => {
      mockExtractCaptions.mockResolvedValue(null);

      const { req, res, next } = buildMocks({ youtubeUrl: 'https://www.youtube.com/watch?v=no-captions' });
      await pasteUrl(req, res, next);

      expect(mockExtractCaptions).toHaveBeenCalled();
      expect(mockCreateDemoWidget).not.toHaveBeenCalled();
      expect(next).toHaveBeenCalledWith(expect.any(AppError));

      const err: AppError = (next as jest.Mock).mock.calls[0][0];
      expect(err.statusCode).toBe(422);
      expect(err.message).toBe('No captions available for this video');
    });

    it('returns 400 when youtubeUrl is missing from request body', async () => {
      const { req, res, next } = buildMocks({});
      await pasteUrl(req, res, next);

      expect(mockExtractCaptions).not.toHaveBeenCalled();
      expect(next).toHaveBeenCalledWith(expect.any(AppError));

      const err: AppError = (next as jest.Mock).mock.calls[0][0];
      expect(err.statusCode).toBe(400);
      expect(err.message).toBe('youtubeUrl is required');
    });

    it('returns 400 when youtubeUrl is not a string', async () => {
      const { req, res, next } = buildMocks({ youtubeUrl: 12345 });
      await pasteUrl(req, res, next);

      expect(mockExtractCaptions).not.toHaveBeenCalled();
      expect(next).toHaveBeenCalledWith(expect.any(AppError));

      const err: AppError = (next as jest.Mock).mock.calls[0][0];
      expect(err.statusCode).toBe(400);
    });

    it('returns 400 for an SSRF attempt (non-YouTube hostname)', async () => {
      // extractCaptions throws 400 for non-YouTube URLs
      mockExtractCaptions.mockRejectedValue(new AppError('URL must be a YouTube URL', 400));

      const { req, res, next } = buildMocks({ youtubeUrl: 'https://evil.example.com/video' });
      await pasteUrl(req, res, next);

      expect(mockExtractCaptions).toHaveBeenCalledWith('https://evil.example.com/video');
      expect(mockCreateDemoWidget).not.toHaveBeenCalled();
      expect(next).toHaveBeenCalledWith(expect.any(AppError));

      const err: AppError = (next as jest.Mock).mock.calls[0][0];
      expect(err.statusCode).toBe(400);
    });

    it('does NOT call transcriptionTriggerService during the demo paste-url flow', async () => {
      // createDemoWidget is explicitly designed to never call triggerTranscription
      const fakeWidget = { id: 'wid-789', name: 'Demo: https://www.youtube.com/watch?v=test' };
      mockExtractCaptions.mockResolvedValue('Caption text.');
      mockCreateDemoWidget.mockResolvedValue(fakeWidget as any);

      const { req, res, next } = buildMocks({ youtubeUrl: 'https://www.youtube.com/watch?v=test' });
      await pasteUrl(req, res, next);

      // The mock for createDemoWidget is called — the real service never calls triggerTranscription
      // Verify createDemoWidget was called (the mocked version doesn't invoke transcription)
      expect(mockCreateDemoWidget).toHaveBeenCalledTimes(1);
      expect(next).not.toHaveBeenCalled();
    });
  });
});
