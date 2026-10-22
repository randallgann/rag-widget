import fs from 'fs';
import os from 'os';
import path from 'path';
import { logger } from '../../config/logger';

/**
 * Upload size caps and the upload temp directory (Issues #38/#39).
 *
 * One source for the cap the user sees and the cap the server enforces: the multer limit, the
 * service's per-type check, the error messages and GET /api/config (which the dashboard reads) all
 * come from here. The defaults match production's real request-body limit (the nginx ingress
 * `proxy-body-size: 100m`); raising them also needs the ingress and pod-storage changes recorded in
 * docs/milestones/ISSUE_38_39_UPLOADS_AND_DEPS.md §1.3.
 *
 *   UPLOAD_MAX_MEDIA_BYTES     audio/video cap (default 100 MB)
 *   UPLOAD_MAX_DOCUMENT_BYTES  PDF/DOCX/TXT cap (default 100 MB)
 *   UPLOAD_TMP_DIR             where multer streams uploads (default <os tmpdir>/llmx-uploads)
 *
 * Uploads are streamed to disk, never held in memory; the request that received a file deletes
 * it when it finishes, and a sweep removes anything a crash left behind.
 */

const MB = 1024 * 1024;

/**
 * What can be uploaded (Issue #43, owner option B): documents only, for every account. Audio and
 * video uploads have no processor yet (#44), so they are refused everywhere, before any charge,
 * with MEDIA_UPLOAD_UNAVAILABLE_MESSAGE (415). The server's lists and the dashboard's (served by
 * GET /api/config) are these.
 */
export const DOCUMENT_FORMATS = ['pdf', 'docx', 'txt'];
export const DOCUMENT_EXTENSIONS = DOCUMENT_FORMATS.map(format => `.${format}`);
export const DOCUMENT_MIME_TYPES = [
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'text/plain',
];
/** Audio and video the product will take once #44 lands: recognised only to say "coming soon". */
export const MEDIA_EXTENSIONS = [
  '.mp3', '.wav', '.flac', '.aac', '.ogg', '.m4a', '.wma',
  '.mp4', '.avi', '.mov', '.mkv', '.wmv', '.webm', '.flv', '.m4v',
];
export const MEDIA_UPLOAD_UNAVAILABLE_MESSAGE = 'Audio and video upload is coming soon. You can upload PDF, DOCX or TXT files.';

/** A document format ('pdf', '.PDF'), case- and dot-insensitive. */
export function isDocumentFormat(format: string | null | undefined): boolean {
  return DOCUMENT_FORMATS.includes((format || '').toLowerCase().replace(/^\./, ''));
}

export function isMediaExtension(ext: string | null | undefined): boolean {
  return MEDIA_EXTENSIONS.includes((ext || '').toLowerCase());
}
export const DEFAULT_MAX_MEDIA_BYTES = 100 * MB;
export const DEFAULT_MAX_DOCUMENT_BYTES = 100 * MB;

/** A temp upload older than this is a crash leftover (no request runs this long). */
export const STALE_UPLOAD_MS = 60 * 60 * 1000;

function positiveBytes(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value <= 0) {
    logger.warn(`${name}=${raw} is not a positive whole number of bytes; using ${fallback}`);
    return fallback;
  }
  return value;
}

export function maxMediaBytes(): number {
  return positiveBytes('UPLOAD_MAX_MEDIA_BYTES', DEFAULT_MAX_MEDIA_BYTES);
}

export function maxDocumentBytes(): number {
  return positiveBytes('UPLOAD_MAX_DOCUMENT_BYTES', DEFAULT_MAX_DOCUMENT_BYTES);
}

/** The largest file any upload may be: multer stops reading the request there. */
export function maxUploadBytes(): number {
  return Math.max(maxMediaBytes(), maxDocumentBytes());
}

export function uploadTmpDir(): string {
  return process.env.UPLOAD_TMP_DIR || path.join(os.tmpdir(), 'llmx-uploads');
}

/** "100 MB", "1.5 GB", "64 KB": the same text in server messages and the dashboard. */
export function formatBytes(bytes: number): string {
  if (bytes >= 1024 * MB) {
    const gb = bytes / (1024 * MB);
    return `${Number.isInteger(gb) ? gb : gb.toFixed(1)} GB`;
  }
  if (bytes >= MB) return `${Math.round(bytes / MB)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/** Delete one temp upload; never throws (a missing file is fine). */
export async function removeTempUpload(filePath: string | undefined): Promise<void> {
  if (!filePath) return;
  await fs.promises.rm(filePath, { force: true }).catch((error: unknown) => {
    logger.warn(`could not delete temp upload: ${error instanceof Error ? error.message : error}`);
  });
}

/** Delete temp uploads older than STALE_UPLOAD_MS (crash leftovers). Returns how many went. */
export async function sweepStaleUploads(dir: string = uploadTmpDir(), now: number = Date.now()): Promise<number> {
  let removed = 0;
  let names: string[];
  try {
    names = await fs.promises.readdir(dir);
  } catch {
    return 0;
  }
  for (const name of names) {
    const filePath = path.join(dir, name);
    try {
      const stat = await fs.promises.stat(filePath);
      if (stat.isFile() && now - stat.mtimeMs > STALE_UPLOAD_MS) {
        await fs.promises.rm(filePath, { force: true });
        removed += 1;
      }
    } catch {
      // gone already, or unreadable: the next sweep tries again
    }
  }
  if (removed > 0) logger.info(`upload temp sweep removed ${removed} stale file(s) from ${dir}`);
  return removed;
}

let sweepTimer: NodeJS.Timeout | null = null;

/** Create the temp dir, sweep it now, then hourly. Idempotent; the timer never keeps the process alive. */
export function startUploadTmpSweep(): void {
  if (sweepTimer) return;
  fs.mkdirSync(uploadTmpDir(), { recursive: true });
  void sweepStaleUploads();
  sweepTimer = setInterval(() => void sweepStaleUploads(), STALE_UPLOAD_MS);
  sweepTimer.unref();
}
