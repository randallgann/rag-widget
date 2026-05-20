/**
 * captionExtractor.ts
 *
 * Extracts auto-captions from YouTube videos using youtube-dl-exec (yt-dlp).
 * This is a captions-ONLY extraction path — no audio download, no Whisper.
 * It includes an SSRF guard that validates the URL is a YouTube domain before
 * invoking any subprocess (threat T-17-SSRF).
 *
 * Decision: D-01 / D-02 — captions-first, Whisper fallback NOT used for anon path.
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import youtubeDl from 'youtube-dl-exec';
import { AppError } from '../../api/middlewares/errorHandler';
import { logger } from '../../config/logger';

/**
 * Allowlist of first-party YouTube hostnames accepted by the SSRF guard.
 * m.youtube.com and music.youtube.com are legitimate share/embed hosts.
 * youtu.be is YouTube's official shortlink domain.
 */
const YOUTUBE_ALLOWED_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
  'youtu.be',
]);

/**
 * Extract auto-captions from a YouTube video as plain text.
 *
 * @param youtubeUrl - A YouTube video URL (https://www.youtube.com/watch?v=... or https://youtu.be/...)
 * @returns Plain text transcript, or null if no auto-captions are available.
 * @throws AppError(400) for invalid or non-YouTube URLs (SSRF guard).
 * @throws AppError(500) for unexpected yt-dlp errors.
 */
export async function extractCaptions(youtubeUrl: string): Promise<string | null> {
  // Step 1: SSRF guard — validate this is a YouTube URL before invoking yt-dlp.
  // Normalise to lowercase to handle any capitalisation variants.
  let hostname: string;
  try {
    hostname = new URL(youtubeUrl).hostname.toLowerCase();
  } catch {
    throw new AppError('Invalid URL', 400);
  }

  if (!YOUTUBE_ALLOWED_HOSTS.has(hostname)) {
    throw new AppError('URL must be a YouTube URL', 400);
  }

  // Step 2: Reconstruct a canonical URL from the validated hostname + extracted video id.
  // Passing the raw user URL to yt-dlp is unsafe — it follows redirects so a
  // youtube.com URL that 30x-redirects off-platform can escape the SSRF guard.
  // A canonical https://www.youtube.com/watch?v=<id> URL eliminates that surface.
  const videoId = extractYouTubeVideoId(youtubeUrl);
  if (!videoId) {
    throw new AppError('Could not extract video ID from YouTube URL', 400);
  }
  const canonicalUrl = `https://www.youtube.com/watch?v=${videoId}`;

  // Step 3: Create temp dir — cleaned up in finally regardless of outcome
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'demo-captions-'));

  try {
    // Step 4: Check if auto-captions exist (dump-json, no audio download)
    // Pass the canonical URL (not the raw user URL) to yt-dlp.
    const info = await youtubeDl(canonicalUrl, {
      dumpSingleJson: true,
      skipDownload: true,
      noCheckCertificates: true,
    } as any) as any;

    const hasAutoCaptions =
      info.automatic_captions &&
      Object.keys(info.automatic_captions).length > 0;

    if (!hasAutoCaptions) {
      logger.debug('No auto-captions available for YouTube video', { youtubeUrl });
      return null;
    }

    // Step 5: Download VTT subtitle file only (no audio/video)
    // Pass the canonical URL to yt-dlp.
    const outputTemplate = path.join(tmpDir, '%(id)s.%(ext)s');
    await youtubeDl(canonicalUrl, {
      skipDownload: true,
      writeAutoSub: true,
      subFormat: 'vtt',
      subLangs: 'en',
      output: outputTemplate,
    } as any);

    // Step 6: Find and read the VTT file
    const files = fs.readdirSync(tmpDir);
    const vttFile = files.find((f: string) => f.endsWith('.vtt'));

    if (!vttFile) {
      logger.debug('No VTT file produced by yt-dlp despite captions flag', { youtubeUrl });
      return null;
    }

    const vttContent = fs.readFileSync(path.join(tmpDir, vttFile), 'utf-8');
    const plainText = parseVttToText(vttContent);

    logger.info('Successfully extracted captions from YouTube video', {
      youtubeUrl,
      textLength: plainText.length,
    });

    return plainText;
  } finally {
    // Always remove the temp dir, even on errors
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

/**
 * Extract the YouTube video ID from a URL.
 * Handles:
 *   - https://www.youtube.com/watch?v=ID  (and other youtube.com subdomains)
 *   - https://youtu.be/ID
 */
function extractYouTubeVideoId(url: string): string | null {
  try {
    const parsed = new URL(url);
    if (parsed.hostname === 'youtu.be') {
      return parsed.pathname.slice(1) || null;
    }
    return parsed.searchParams.get('v');
  } catch {
    return null;
  }
}

/**
 * Parse a VTT (WebVTT) caption file into plain text.
 *
 * Strips:
 * - WEBVTT header line
 * - Timestamp cue lines (HH:MM:SS.mmm --> HH:MM:SS.mmm)
 * - >>> prefix lines (yt-dlp issue #14530 — progressive dedup artifacts)
 * - Bare cue-number lines (digits-only lines)
 * - Inline HTML/VTT tags (<c.colorXXX>, <b>, etc.)
 * - Excess blank lines
 */
function parseVttToText(vtt: string): string {
  return vtt
    .replace(/^WEBVTT.*$/m, '')                           // Strip WEBVTT header
    .replace(/^\d{2}:\d{2}:\d{2}\.\d{3} --> .*$/gm, '') // Strip timestamp lines
    .replace(/^>>>.*/gm, '')                              // Strip >>> dedup artifacts (#14530)
    .replace(/<[^>]+>/g, '')                              // Strip inline tags
    .replace(/^\d+$/gm, '')                               // Strip bare cue-number lines
    .replace(/\n{2,}/g, '\n')                             // Collapse multiple blank lines
    .trim();
}
