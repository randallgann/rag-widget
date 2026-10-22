import path from 'path';
import { AppError } from '../../api/middlewares/errorHandler';
import { isDocumentFormat, MEDIA_UPLOAD_UNAVAILABLE_MESSAGE } from './uploadLimits';

/**
 * The documents-only gate (Issue #43, owner option B; planner R1). Audio and video uploads have no
 * processor yet (#44), so every place that would accept, price or charge one asks here first and
 * refuses with 415 "coming soon" before any lock, debit or publish:
 *   - uploadService.validateFile (the upload itself; multer's fileFilter refuses first);
 *   - the upload quote and process endpoints (uploadController), and uploadService.startProcessing
 *     after its locked read and before the debit;
 *   - widget content: createUploadContent and a retry of an upload source.
 *
 * The media charging code (#34 P3-R6) stays in place for #44 behind this gate. Its tests mock this
 * module open; the gate's own tests run it for real.
 */

export function mediaUploadUnavailable(): AppError {
  return new AppError(MEDIA_UPLOAD_UNAVAILABLE_MESSAGE, 415);
}

/** Throws the 415 unless the format ('pdf', '.docx') is a document. */
export function assertDocumentFormat(format: string | null | undefined): void {
  if (!isDocumentFormat(format)) throw mediaUploadUnavailable();
}

/** Throws the 415 unless the file name has a document extension. */
export function assertDocumentFilename(filename: string): void {
  assertDocumentFormat(path.extname(filename));
}
