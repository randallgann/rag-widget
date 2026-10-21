import Channel from '../../db/models/Channel';
import { problems } from '../../api/middlewares/problemDetails';
import { ProgrammaticPrincipal, ProgrammaticAction } from '../../types/programmaticApi';

/**
 * Central authorization gate for every /v1 controller (B4).
 *
 * Enforces, in order:
 *   1. action scope   — the key must carry the required scope        -> 403
 *   2. owner-ownership — the channel must belong to the key's owner  -> 404
 *      (404, not 403, so foreign channel IDs are indistinguishable
 *      from nonexistent ones — no existence leak)
 *   3. channel allowlist — unless the key opted into all_channels    -> 403
 *
 * Returns the Channel so controllers never re-fetch (and never hand-roll
 * `where: { userId }` scoping).
 */
export async function authorizeChannelAccess(
  principal: ProgrammaticPrincipal,
  channelId: string,
  action: ProgrammaticAction
): Promise<Channel> {
  if (!principal.scopes.includes(action)) {
    throw problems.forbidden(`This key does not have the '${action}' scope.`);
  }

  let channel: Channel | null = null;
  try {
    channel = await Channel.findOne({ where: { id: channelId } });
  } catch (_error) {
    // Malformed UUIDs make Postgres throw on the cast — treat as not found
    channel = null;
  }

  if (!channel || channel.userId !== principal.ownerUserId) {
    throw problems.notFound(`Channel '${channelId}' does not exist.`);
  }

  if (!principal.allChannels && !principal.allowedChannelIds.includes(channel.id)) {
    throw problems.forbidden(`This key is not scoped to channel '${channelId}'.`);
  }

  return channel;
}

/**
 * authorizeChannelAccess, then 404 unless the row is a collection (T1 ruling 2). Shared by
 * the collections façade and collection-scoped reads such as the transcript endpoint (T2).
 */
export async function authorizeCollectionAccess(
  principal: ProgrammaticPrincipal,
  collectionId: string,
  action: ProgrammaticAction
): Promise<Channel> {
  const channel = await authorizeChannelAccess(principal, collectionId, action);
  if (channel.kind !== 'collection') {
    throw problems.notFound(`Collection '${collectionId}' does not exist.`);
  }
  return channel;
}

/**
 * The collection-query gate (TC1 D2), used ONLY by POST /v1/collections/{id}/query (the keyed
 * controller and the x402 halves). The `query` scope is still required, so a ct_ token (read
 * only) stays refused. A PUBLIC collection then skips the owner and allowlist checks: the
 * allowlist scopes the caller's own channels, and a public collection is not one of them.
 * Anything else (private, missing, malformed, kind 'channel') is exactly
 * authorizeCollectionAccess. authorizeChannelAccess is unchanged, so /v1/query and every read
 * stay owner-only.
 */
export async function authorizeCollectionQuery(
  principal: ProgrammaticPrincipal,
  collectionId: string
): Promise<Channel> {
  if (!principal.scopes.includes('query')) {
    throw problems.forbidden(`This key does not have the 'query' scope.`);
  }
  let channel: Channel | null = null;
  try {
    channel = await Channel.findOne({ where: { id: collectionId } });
  } catch (_error) {
    channel = null; // a malformed uuid: authorizeCollectionAccess answers 404 below
  }
  if (channel && channel.kind === 'collection' && channel.visibility === 'public') {
    return channel;
  }
  return authorizeCollectionAccess(principal, collectionId, 'query');
}

/**
 * Scope-only check for endpoints without a channel in the path
 * (e.g. GET /v1/channels, GET /v1/usage).
 */
export function requireScope(principal: ProgrammaticPrincipal, action: ProgrammaticAction): void {
  if (!principal.scopes.includes(action)) {
    throw problems.forbidden(`This key does not have the '${action}' scope.`);
  }
}
