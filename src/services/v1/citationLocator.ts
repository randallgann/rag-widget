import TranscriptCache from '../../db/models/TranscriptCache';
import { transcriptCacheService } from '../transcription/transcriptCacheService';
import { logger } from '../../config/logger';

/**
 * Citation `locator.start_seconds` from the transcript cache (ruling R6, T2-P4): the
 * segment index chat-copilot keeps in the document id (video_<id>_<NNN>) points into the
 * same segment array the cache object holds. Best-effort and bounded: at most
 * MAX_LOCATOR_READS object reads per query, in parallel, within LOCATOR_TIMEOUT_MS
 * overall; a small LRU keyed by cache row id avoids re-reading for repeated queries.
 * Anything that fails or is late simply yields no start_seconds.
 */

export const MAX_LOCATOR_READS = 10;
export const LOCATOR_TIMEOUT_MS = 2000;
const LRU_SIZE = 50;

const lru = new Map<string, number[]>();

function remember(rowId: string, starts: number[]): void {
  lru.delete(rowId);
  lru.set(rowId, starts);
  while (lru.size > LRU_SIZE) {
    const oldest = lru.keys().next().value;
    if (oldest === undefined) break;
    lru.delete(oldest);
  }
}

function recall(rowId: string): number[] | undefined {
  const starts = lru.get(rowId);
  if (starts) {
    lru.delete(rowId);
    lru.set(rowId, starts);
  }
  return starts;
}

/** Segment start times per completed cache row id, for those available in time. */
export async function segmentStartsFor(rowIds: string[]): Promise<Map<string, number[]>> {
  const result = new Map<string, number[]>();
  const misses: string[] = [];
  for (const rowId of new Set(rowIds)) {
    const cached = recall(rowId);
    if (cached) {
      result.set(rowId, cached);
    } else {
      misses.push(rowId);
    }
  }
  const reads = misses.slice(0, MAX_LOCATOR_READS).map(async rowId => {
    const row = await TranscriptCache.findByPk(rowId);
    if (!row || row.status !== 'completed') return;
    const data = await transcriptCacheService.readTranscript(row);
    const starts = data.segments.map(segment => segment.start_time);
    remember(rowId, starts);
    result.set(rowId, starts);
  });
  if (reads.length === 0) {
    return result;
  }
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<'timeout'>(resolve => {
    timer = setTimeout(() => resolve('timeout'), LOCATOR_TIMEOUT_MS);
  });
  const outcome = await Promise.race([Promise.allSettled(reads), timeout]);
  clearTimeout(timer);
  if (outcome === 'timeout') {
    logger.debug(`Citation locator: ${reads.length} cache read(s) did not finish within ${LOCATOR_TIMEOUT_MS}ms`);
  } else {
    const failed = outcome.filter(r => r.status === 'rejected').length;
    if (failed > 0) logger.debug(`Citation locator: ${failed} cache read(s) failed`);
  }
  // A snapshot: reads still in flight may add to the LRU later, never to this answer.
  return new Map(result);
}

/** Test hook. */
export function resetCitationLocatorCache(): void {
  lru.clear();
}
