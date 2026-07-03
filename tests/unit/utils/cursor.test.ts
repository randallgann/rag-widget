import { describe, it, expect } from '@jest/globals';
import { encodeCursor, decodeCursor } from '../../../src/utils/cursor';

describe('cursor pagination encoding', () => {
  it('round-trips a payload', () => {
    const payload = { createdAt: '2026-07-03T00:00:00.000Z', id: 'abc-123' };
    expect(decodeCursor(encodeCursor(payload))).toEqual(payload);
  });

  it('is opaque (base64url, no raw JSON)', () => {
    const cursor = encodeCursor({ createdAt: '2026-07-03T00:00:00.000Z', id: 'abc-123' });
    expect(cursor).not.toContain('{');
    expect(cursor).toMatch(/^[A-Za-z0-9_-]+$/);
  });

  it.each([
    ['garbage', 'not-a-cursor'],
    ['valid base64 of non-json', Buffer.from('hello').toString('base64url')],
    ['missing fields', Buffer.from(JSON.stringify({ id: 'x' })).toString('base64url')],
    ['bad date', Buffer.from(JSON.stringify({ createdAt: 'nope', id: 'x' })).toString('base64url')],
    ['wrong types', Buffer.from(JSON.stringify({ createdAt: 5, id: 7 })).toString('base64url')]
  ])('rejects invalid cursors (%s)', (_label, cursor) => {
    expect(decodeCursor(cursor)).toBeNull();
  });
});
