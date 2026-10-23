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

export const USAGE = `usage: node dist/scripts/talks-curate.js > talks.csv
  Read-only curation of the Conference Talks CSV from the sources in src/scripts/talks/sources.ts.
  Reads YOUTUBE_API_KEY from the environment (run it in the api-service pod); takes no arguments.
  The CSV goes to stdout; the resolved playlists and counts, or every source problem, go to stderr.
`;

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
  argv: string[] = process.argv,
): Promise<number> {
  // --help prints the usage and runs nothing (§10.9); any other argument is a usage error.
  const args = argv.slice(2);
  if (args.some(a => a === '--help' || a === '-h')) {
    out(USAGE);
    return 0;
  }
  if (args.length) {
    err(`unknown argument ${args[0]}\n${USAGE}`);
    return 2;
  }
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
    const { rows, resolved, problems: sourceProblems } = await curate(TALK_SOURCES, dataApi(key, fetchImpl));
    if (sourceProblems.length) {
      const listed = sourceProblems.map(p => `  - ${p.split(key).join('[key]')}`).join('\n');
      err(`FAILED ${sourceProblems.length} source problem(s); no CSV written. Fix sources.ts and rerun:\n${listed}\n`);
      return 1;
    }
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

/**
 * End the CLI with `run`'s exit code once stdout has drained. process.exit() ends the process at
 * once, and a large CSV still buffered for a pipe (kubectl exec ... > talks.csv) is cut off; setting
 * process.exitCode lets Node exit by itself after the write completes (TC3 rider, §11.2.9a).
 */
export function finish(run: Promise<number>): Promise<void> {
  return run.then(code => {
    process.exitCode = code;
  });
}

if (require.main === module) {
  void finish(main());
}
