import Channel from '../../db/models/Channel';
import Video from '../../db/models/Video';
import { problems } from '../../api/middlewares/problemDetails';
import { ProgrammaticPrincipal } from '../../types/programmaticApi';

const YOUTUBE_VIDEO_ID_PATTERN = /^[A-Za-z0-9_-]{11}$/;

/** Why YouTube refused a video, in add_source's 400 wording (the field error's message). */
const REJECTION_MESSAGES: Record<string, string> = {
  private: 'video is private',
  live: 'video is live and cannot be transcribed yet',
  upcoming: 'video is upcoming and cannot be transcribed yet',
  too_long: 'video is longer than the maximum length',
  not_found: 'video not found on YouTube',
};

/**
 * /v1 write-side ingestion (DM1: video only), the MCP add_source tool. Since Issue #34 P3 (R5) it
 * is a charged channel ingest: it goes through ingestJobService.accept() like
 * /v1/collections/{id}/sources, so the key's owner is quoted and debited at the ingest rate
 * (402 "Insufficient balance" when short), the Video row is created in the same transaction as
 * the debit, and a video that fails to queue is failed and refunded. The public contract stays:
 * the Source shape for the one video, 409 for a video already in the channel.
 */
class V1IngestionService {
  async addVideoSource(principal: ProgrammaticPrincipal, channel: Channel, youtubeVideoId: string): Promise<Video> {
    if (!YOUTUBE_VIDEO_ID_PATTERN.test(youtubeVideoId)) {
      throw problems.badRequest('youtube_video_id is not a valid YouTube video id.', [
        { field: 'youtube_video_id', message: 'must be an 11-character YouTube video id' }
      ]);
    }

    const existing = await Video.findOne({
      where: { channelId: channel.id, youtubeId: youtubeVideoId }
    });
    if (existing) {
      throw problems.conflict(
        `Video '${youtubeVideoId}' already exists in channel '${channel.id}' as source '${existing.id}'.`
      );
    }

    // Imported lazily: a static import pulls the ingest graph into suites that mock config/db.
    const { ingestJobService } = await import('../ingest/ingestJobService');
    const job = await ingestJobService.accept(principal, channel, {
      url: `https://www.youtube.com/watch?v=${youtubeVideoId}`,
    });

    const video = await Video.findOne({ where: { ingestJobId: job.id, youtubeId: youtubeVideoId } });
    if (video) {
      return video;
    }

    // Nothing was created, and nothing was charged (the job priced zero new videos).
    const raced = await Video.findOne({ where: { channelId: channel.id, youtubeId: youtubeVideoId } });
    if (raced) {
      throw problems.conflict(
        `Video '${youtubeVideoId}' already exists in channel '${channel.id}' as source '${raced.id}'.`
      );
    }
    const reason = (job.rejected || [])
      .map(r => (r as unknown as { reason?: string }).reason)
      .find((r): r is string => typeof r === 'string') ?? 'not_found';
    const message = REJECTION_MESSAGES[reason] ?? `video was rejected (${reason})`;
    throw problems.badRequest(
      `YouTube video '${youtubeVideoId}' cannot be transcribed: ${message}.`,
      [{ field: 'youtube_video_id', message }]
    );
  }
}

export const v1IngestionService = new V1IngestionService();
