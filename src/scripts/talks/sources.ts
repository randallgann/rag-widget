/**
 * The Conference Talks sources (TC2; TALKS_COLLECTION_PLAN.md §3, §6 Q5, §10.2).
 *
 * One entry per playlist, in §3 order (the ingest runs them in this order). An entry names its
 * playlist one of two ways:
 *   - `playlistId`: a YouTube playlist id. Only its format is checked here (PL + 11 to 40
 *     characters; PL + 11 and PL + 32 are both real, §10.9/§10.10); the Data API proves it exists,
 *     and talks-curate reports one that doesn't;
 *   - `channelHandle` + `titleContains`: resolved by talks-curate through the Data API
 *     (channels?forHandle -> playlists?channelId, every word matched case-insensitively), for a
 *     source whose id isn't known yet. A handle or title that matches no playlist, or more than
 *     one, is reported with the candidates listed.
 * Every resolved playlist's id and title is printed for the CSV review.
 *
 * `take` is the §3 selection (after the ≥10 min, keynote and highlight filters, top-N by views).
 * `take: 0` keeps a source listed but selects nothing (AGNTCon + MCPCon until its channel is
 * confirmed, §6 Q5). `speakerPattern` picks the title parser (speakers.ts); speakers are
 * best-effort and fixed by hand in the CSV review.
 */

export type SpeakerPattern = 'dash-suffix' | 'pipe-suffix' | 'colon-prefix' | 'by-suffix' | 'none';

export interface TalkSource {
  conference: string;
  conference_slug: string;
  year: number;
  event_label?: string;
  take: number;
  playlistId?: string;
  channelHandle?: string;
  titleContains?: string[];
  speakerPattern: SpeakerPattern;
}

export const TALK_SOURCES: TalkSource[] = [
  {
    // "AIE World's Fair 2026 Complete Playlist", 392 videos (§10.9).
    conference: "AI Engineer World's Fair", conference_slug: 'ai-engineer-worlds-fair', year: 2026, take: 120,
    playlistId: 'PLDyBmFH9HlVc', speakerPattern: 'dash-suffix',
  },
  {
    conference: 'AI Engineer Europe', conference_slug: 'ai-engineer-europe', year: 2026, take: 60,
    playlistId: 'PLcfpQ4tk2k0W4IhTx8dgBjTEYRmbEHcpP', speakerPattern: 'dash-suffix',
  },
  {
    conference: 'KubeCon + CloudNativeCon Europe', conference_slug: 'kubecon-eu', year: 2026, take: 70,
    playlistId: 'PLj6h78yzYM2MXCOWSN9CqqID6OOvF7wxL', speakerPattern: 'dash-suffix',
  },
  {
    // "Google Cloud Next '26" on @googlecloudevents, 159 videos (§10.9).
    conference: 'Google Cloud Next', conference_slug: 'google-cloud-next', year: 2026, take: 60,
    playlistId: 'PLFZU5nT4APFA', speakerPattern: 'none',
  },
  {
    conference: 'Microsoft Build', conference_slug: 'microsoft-build', year: 2026, take: 50,
    playlistId: 'PLlrxD0HtieHicIn65R7Oi_1nFXQr4SbtU', speakerPattern: 'none',
  },
  {
    conference: 'PyCon US', conference_slug: 'pycon-us', year: 2026, take: 40,
    playlistId: 'PL2Uw4_HvXqvYg5fYUg9tzVrY3zCT7W7Y7', speakerPattern: 'dash-suffix',
  },
  {
    conference: 'Google I/O', conference_slug: 'google-io', year: 2026, take: 30,
    playlistId: 'PLOU2XLYxmsIJ6IFQouiKfM169TVOKx6Ej', speakerPattern: 'none',
  },
  {
    conference: 'Code with Claude', conference_slug: 'code-with-claude', year: 2026, event_label: 'San Francisco', take: 19,
    playlistId: 'PLmWCw1CzcFim2obQ-w3ohbULOfwp5lApR', speakerPattern: 'none',
  },
  {
    conference: 'Code with Claude', conference_slug: 'code-with-claude', year: 2026, event_label: 'London', take: 37,
    playlistId: 'PLmWCw1CzcFilPJdvw6scjHjbBripZWFps', speakerPattern: 'none',
  },
  {
    // "DevDay 2026", 8 videos (§10.9).
    conference: 'OpenAI DevDay', conference_slug: 'openai-devday', year: 2026, take: 8,
    playlistId: 'PLVE0XvC14ML8', speakerPattern: 'none',
  },
  {
    // TALKS_REFRESH batch 1 (R1): "Interrupt 2026", 33 videos; the "Interrupt 2026 NYC" list (PLWBWoNIVpuhA) is a subset of it,
    // so one entry and no event_label (London and NYC are in the titles). take 40 > 33, so the ranking never cuts a talk.
    conference: 'LangChain Interrupt', conference_slug: 'langchain-interrupt', year: 2026, take: 40,
    playlistId: 'PLfaIDFEXuae2uJrYpdMZz_HbFfCfYIlVR', speakerPattern: 'none',
  },
  {
    // §6 Q5: added once its YouTube channel is confirmed; listed, selects nothing until then.
    conference: 'AGNTCon + MCPCon Europe', conference_slug: 'agntcon-mcpcon-eu', year: 2026, take: 0,
    channelHandle: '@unconfirmed', titleContains: ['AGNTCon'], speakerPattern: 'none',
  },
];

// The FORMAT of a PL playlist id only (§10.10): its length varies (PL + 11 and PL + 32 are both
// real, §10.9). Whether it exists is the Data API's answer, reported by talks-curate.
const PLAYLIST_ID = /^PL[A-Za-z0-9_-]{11,40}$/;
const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** Every problem with the source list (empty = valid). */
export function validateSources(sources: TalkSource[] = TALK_SOURCES): string[] {
  const problems: string[] = [];
  sources.forEach((source, i) => {
    const at = `source ${i + 1} (${source.conference || '?'}${source.event_label ? ` ${source.event_label}` : ''})`;
    if (!source.conference?.trim()) problems.push(`${at}: conference is required`);
    if (!SLUG.test(source.conference_slug || '')) problems.push(`${at}: conference_slug must be lower-case words joined by '-'`);
    if (!Number.isInteger(source.year) || source.year < 2000 || source.year > 2100) problems.push(`${at}: year must be a four-digit year`);
    if (!Number.isInteger(source.take) || source.take < 0 || source.take > 500) problems.push(`${at}: take must be a whole number from 0 to 500 (one job per source)`);
    const byId = source.playlistId !== undefined;
    const byHandle = source.channelHandle !== undefined || source.titleContains !== undefined;
    if (byId === byHandle) {
      problems.push(`${at}: give either a playlistId or a channelHandle + titleContains, not both or neither`);
    } else if (byId && !PLAYLIST_ID.test(source.playlistId!)) {
      problems.push(`${at}: playlistId ${source.playlistId} is not a playlist id (PL followed by 11 to 40 letters, digits, _ or -)`);
    } else if (byHandle && (!/^@[A-Za-z0-9._-]+$/.test(source.channelHandle || '') || !source.titleContains?.length || source.titleContains.some(w => !w.trim()))) {
      problems.push(`${at}: channelHandle must be an @handle and titleContains a list of words`);
    }
  });
  return problems;
}
