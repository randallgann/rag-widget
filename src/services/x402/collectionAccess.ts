import { Op, literal } from 'sequelize';
import Channel from '../../db/models/Channel';
import { logger } from '../../config/logger';

/**
 * The x402 retention clock (T3, ruling R4). channels.last_accessed_at is touched by every
 * collection-token read and every paid x402 request on a collection, and the retention sweep
 * deletes payer-owned collections whose clock is older than X402_RETENTION_DAYS.
 *
 * One conditional UPDATE, no read first:
 *   - throttled: only when the stored value is null or older than 5 minutes, so a busy token
 *     costs one write per 5 minutes, not one per request;
 *   - payer-owned only: the WHERE requires the owner to be a user_kind 'x402_payer', so a keyed
 *     user's collection is never touched (it also has a ct_ token, minted at transcribe), and
 *     its column stays null;
 *   - silent: a read is not an edit, so updated_at stays put.
 * A failure is logged and never fails the read.
 */

export const TOUCH_THROTTLE_MS = 5 * 60 * 1000;

const PAYER_OWNED = literal(`(SELECT id FROM users WHERE user_kind = 'x402_payer')`);

export async function touchAccess(channelId: string, now: Date = new Date()): Promise<boolean> {
  try {
    const [affected] = await Channel.update({ lastAccessedAt: now }, {
      where: {
        id: channelId,
        userId: { [Op.in]: PAYER_OWNED },
        [Op.or]: [
          { lastAccessedAt: null },
          { lastAccessedAt: { [Op.lt]: new Date(now.getTime() - TOUCH_THROTTLE_MS) } },
        ],
      },
      silent: true,
    });
    return affected > 0;
  } catch (error: unknown) {
    logger.warn(`Could not record access to collection ${channelId}: ${error instanceof Error ? error.message : error}`);
    return false;
  }
}
