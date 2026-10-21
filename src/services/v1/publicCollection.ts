import type Channel from '../../db/models/Channel';
import { problems } from '../../api/middlewares/problemDetails';

/** Whether a collection-route query runs under the public rules (TC1): a collection marked public. */
export function isPublicCollection(channel: Pick<Channel, 'kind' | 'visibility'>): boolean {
  return channel.kind === 'collection' && channel.visibility === 'public';
}

/**
 * TC1 D5: public-collection queries are single-turn, so one caller can never continue another's
 * session. A supplied session_id is refused (400) before anything runs or is charged.
 */
export function refusePublicSession(channel: Pick<Channel, 'kind' | 'visibility'>, sessionId: string | undefined): void {
  if (sessionId !== undefined && isPublicCollection(channel)) {
    throw problems.badRequest('session_id is not supported on public collections.', [
      { field: 'session_id', message: 'public collections answer single-turn queries; omit session_id' },
    ]);
  }
}
