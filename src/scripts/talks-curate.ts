/**
 * Curate the Conference Talks CSV (TC2; TALKS_COLLECTION_PLAN.md §10.2). READ-ONLY: YouTube Data
 * API reads only, no database, no writes. It lives under src/ so `tsc` emits it to dist/scripts/
 * and it ships in the image, where the pod's YOUTUBE_API_KEY is (§6 Q6: the key is never copied).
 *
 *   kubectl -n rag-widget exec deploy/api-service -- node dist/scripts/talks-curate.js > 2026.csv
 *
 * The CSV goes to stdout; each resolved playlist (id and title) and the per-source counts go to
 * stderr, for the review. The key is read from the environment and only ever placed in the
 * request URL; it is never printed, and errors name the API path, never the URL.
 */
import { toCsv } from './talks/csv';
import { curate, DataApi } from './talks/curate';
import { TALK_SOURCES, validateSources } from './talks/sources';

const API_BASE = 'https://www.googleapis.com/youtube/v3';

/** A Data API caller holding the key. Errors carry the path and Google's message, never the URL. */
export function dataApi(key: string, fetchImpl: typeof fetch = fetch): DataApi {
  return async (path, params) => {
    const query = new URLSearchParams({ ...params, key });
    const response = await fetchImpl(`${API_BASE}/${path}?${query.toString()}`);
    const body = await response.json().catch(() => null) as { error?: { message?: string } } | null;
    if (!response.ok) {
      const message = (body?.error?.message ?? '').split(key).join('[key]');
      throw new Error(`YouTube Data API ${path}: HTTP ${response.status}${message ? ` (${message})` : ''}`);
    }
    return body;
  };
}

export async function main(
  env: NodeJS.ProcessEnv = process.env,
  out: (text: string) => void = text => process.stdout.write(text),
  err: (text: string) => void = text => process.stderr.write(text),
  fetchImpl: typeof fetch = fetch,
): Promise<number> {
  const problems = validateSources();
  if (problems.length) {
    err(`sources.ts is invalid:\n${problems.join('\n')}\n`);
    return 2;
  }
  const key = env.YOUTUBE_API_KEY;
  if (!key) {
    err('YOUTUBE_API_KEY is not set (run it in the api-service pod).\n');
    return 2;
  }
  try {
    const { rows, resolved } = await curate(TALK_SOURCES, dataApi(key, fetchImpl));
    for (const r of resolved) {
      err(`${r.conference}${r.event_label ? ` (${r.event_label})` : ''}: playlist ${r.playlistId} "${r.title}" — ${r.candidates} candidates, ${r.selected} selected\n`);
    }
    err(`total: ${rows.length} candidates, ${rows.filter(r => r.selected).length} selected\n`);
    out(toCsv(rows));
    return 0;
  } catch (error: unknown) {
    err(`FAILED ${(error instanceof Error ? error.message : String(error)).split(key).join('[key]')}\n`);
    return 1;
  }
}

if (require.main === module) {
  main().then(code => process.exit(code));
}
