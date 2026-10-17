import type { TranscriptData } from './transcriptMemoryService';

/**
 * Parse a transcript object as stored in GCS: the worker's array format
 * ([{ text, metadata: { title, video_url, video_id, timestamp_start, timestamp_end } }])
 * or an already-converted TranscriptData. Throws on anything else.
 *
 * A pure module so both the worker-completion download (transcriptMemoryService) and the
 * cache read (transcriptCacheService) use one parser without loading each other's graph.
 */
export function parseTranscriptObject(rawData: unknown): TranscriptData {
  if (Array.isArray(rawData)) {
    // Handle array format from transcription service
    // Convert to expected format
    const videoMetadata = rawData[0]?.metadata || {};
    return {
      video_id: videoMetadata.video_id || '',
      video_title: videoMetadata.title || '',
      video_url: videoMetadata.video_url || '',
      segments: rawData.map((item, index) => ({
        text: item.text || '',
        start_time: item.metadata?.timestamp_start || (index * 30),
        end_time: item.metadata?.timestamp_end || ((index + 1) * 30)
      }))
    };
  }
  if (rawData && typeof rawData === 'object' && 'segments' in rawData) {
    // Already in expected format
    return rawData as TranscriptData;
  }
  // Unknown format
  throw new Error('Unknown transcript format');
}
