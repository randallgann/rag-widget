import { describe, it, expect } from '@jest/globals';

/**
 * Issue #43: the dashboard's upload lists mirror the server's documents-only lists. This pins them
 * equal, so the UI never offers what the server refuses (or the other way round).
 */

import {
  MEDIA_UPLOAD_UNAVAILABLE_MESSAGE as CLIENT_MESSAGE,
  SUPPORTED_DOCUMENT_FORMATS,
  SUPPORTED_FORMATS,
  SUPPORTED_AUDIO_FORMATS,
  SUPPORTED_VIDEO_FORMATS,
} from '../../../src/contexts/UploadContext';
import {
  DOCUMENT_EXTENSIONS,
  MEDIA_EXTENSIONS,
  MEDIA_UPLOAD_UNAVAILABLE_MESSAGE as SERVER_MESSAGE,
} from '../../../src/services/uploads/uploadLimits';

describe('client and server upload lists', () => {
  it('the uploadable formats are exactly the server\'s documents', () => {
    expect([...SUPPORTED_FORMATS].sort()).toEqual([...DOCUMENT_EXTENSIONS].sort());
    expect([...SUPPORTED_DOCUMENT_FORMATS].sort()).toEqual([...DOCUMENT_EXTENSIONS].sort());
  });

  it('the media the client recognises (to say "coming soon") is the server\'s media list', () => {
    expect([...SUPPORTED_AUDIO_FORMATS, ...SUPPORTED_VIDEO_FORMATS].sort()).toEqual([...MEDIA_EXTENSIONS].sort());
  });

  it('the "coming soon" text is the same', () => {
    expect(CLIENT_MESSAGE).toBe(SERVER_MESSAGE);
  });
});
