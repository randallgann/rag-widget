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
 * Regex to validate that a URL's hostname belongs to YouTube only.
 * Matches: youtube.com, www.youtube.com, youtu.be
 * Used to prevent SSRF via attacker-controlled URL passed to yt-dlp subprocess.
 */
const YOUTUBE_HOSTNAME_RE = /^(www\.)?(youtube\.com|youtu\.be)$/;

/**
 * Extract auto-captions from a YouTube video as plain text.
 *
 * @param youtubeUrl - A YouTube video URL (https://www.youtube.com/watch?v=... or https://youtu.be/...)
 * @returns Plain text transcript, or null if no auto-captions are available.
 * @throws AppError(400) for invalid or non-YouTube URLs (SSRF guard).
 * @throws AppError(500) for unexpected yt-dlp errors.
 */
export async function extractCaptions(youtubeUrl: string): Promise<string | null> {
  // Step 1: SSRF guard — validate this is a YouTube URL before invoking yt-dlp
  let hostname: string;
  try {
    hostname = new URL(youtubeUrl).hostname;
  } catch {
    throw new AppError('Invalid URL', 400);
  }

  if (!YOUTUBE_HOSTNAME_RE.test(hostname)) {
    throw new AppError('URL must be a YouTube URL', 400);
  }

  // Step 2: Create temp dir — cleaned up in finally regardless of outcome
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'demo-captions-'));

  try {
    // Step 3: Check if auto-captions exist (dump-json, no audio download)
    const info = await youtubeDl(youtubeUrl, {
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

    // Step 4: Download VTT subtitle file only (no audio/video)
    const outputTemplate = path.join(tmpDir, '%(id)s.%(ext)s');
    await youtubeDl(youtubeUrl, {
      skipDownload: true,
      writeAutoSub: true,
      subFormat: 'vtt',
      subLangs: 'en',
      output: outputTemplate,
    } as any);

    // Step 5: Find and read the VTT file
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
