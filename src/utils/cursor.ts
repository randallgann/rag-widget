/**
 * Opaque keyset-pagination cursors for /v1 list endpoints (G4).
 * Encodes the (created_at, id) position of the last item of a page; lists are
 * ordered created_at DESC, id DESC so the cursor is stable under inserts.
 */

export interface CursorPayload {
  /** ISO timestamp of the last item's created_at */
  createdAt: string;
  /** Tie-breaker id of the last item */
  id: string;
}

export function encodeCursor(payload: CursorPayload): string {
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
}

export function decodeCursor(cursor: string): CursorPayload | null {
  try {
    const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (typeof parsed?.createdAt !== 'string' || typeof parsed?.id !== 'string') {
      return null;
    }
    if (Number.isNaN(Date.parse(parsed.createdAt))) {
      return null;
    }
    return { createdAt: parsed.createdAt, id: parsed.id };
  } catch (_error) {
    return null;
  }
}
