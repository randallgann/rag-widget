/**
 * Wave 0 stub — captionExtractor.test.ts
 * Owner: 17-03 / Wave 2
 *
 * These are placeholder tests (it.todo) that will be filled in by plan 17-03.
 * They exist here so the test suite has a feedback loop from the first commit.
 */

describe('captionExtractor', () => {
  describe('extractCaptions', () => {
    it.todo('returns plain text string for a YouTube video that has auto-captions');

    it.todo('returns null for a YouTube video that has no auto-captions');

    it.todo('throws AppError 400 for an invalid URL (not youtube.com / youtu.be)');

    it.todo('throws AppError 400 for an SSRF attempt (non-YouTube hostname)');

    it.todo('cleans up temp dir in finally block even when yt-dlp throws');
  });

  describe('parseVttToText (internal helper)', () => {
    it.todo('strips WEBVTT header line from output');

    it.todo('strips timestamp cue lines (HH:MM:SS.mmm --> HH:MM:SS.mmm)');

    it.todo('strips >>> dedup artifacts (yt-dlp issue #14530)');

    it.todo('strips inline HTML tags from cue text');

    it.todo('collapses multiple blank lines into a single newline');
  });
});
