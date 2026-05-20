/**
 * Wave 0 stub — demoController.test.ts
 * Owner: 17-04 / Wave 3
 *
 * These are placeholder tests (it.todo) that will be filled in by plan 17-04.
 * They exist here so the test suite has a feedback loop from the first commit.
 */

describe('demoController', () => {
  describe('POST /api/v1/demo/paste-url', () => {
    it.todo('returns 201 with demoWidgetId when youtubeUrl has auto-captions (mocked yt-dlp)');

    it.todo('returns 422 when extractCaptions returns null (no captions available)');

    it.todo('returns 400 when youtubeUrl is missing from request body');

    it.todo('returns 400 when youtubeUrl is not a string');

    it.todo('returns 400 for an SSRF attempt (non-YouTube hostname)');

    it.todo('does NOT call transcriptionTriggerService during the demo paste-url flow');

    it.todo('response shape is { status: "success", data: { demoWidgetId, widgetName } }');
  });
});
