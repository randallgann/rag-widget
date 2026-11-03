import React, { useCallback, useEffect, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { BrandLockup } from '../../components/brand-logo';
import { createLogger } from '../../utils/logger';

const logger = createLogger('PUBLIC_SEARCH');

/**
 * #51: the public house-collection search page (route /talks; ISSUE_51 §1.3, items 7–11).
 *
 * Open to anyone. A visitor with no session searches on the web allowance; a signed-in visitor
 * searches on their account (the dashboard's Bearer, through `authenticatedFetch`). The page
 * sends only the question and filters: no API key, no token of its own. The search is in the
 * URL (/talks?q=…&conference=…&year=…&speaker=…) so a result can be shared, and a link with `q`
 * runs on load. Slug-parametrized: another house collection reuses it with its own slug.
 */

export interface PublicSearchPageProps {
  slug: string;
  /** The page's path, for the share URL and the sign-in return (e.g. /talks). */
  pagePath: string;
  isAuthenticated: boolean;
  isAuthLoading: boolean;
  authenticatedFetch: (url: string, options?: RequestInit) => Promise<Response>;
}

interface Conference { slug: string; label: string; count: number }
interface Allowance { kind: 'anon' | 'account'; limit: number; remaining: number | null }
interface Meta {
  slug: string;
  title: string;
  tagline: string;
  count: number;
  conferences?: Conference[];
  years?: number[];
  example_questions: string[];
  allowance: Allowance;
  sign_in_url: string;
  signed_in: boolean;
}
interface Citation {
  type: 'video';
  source_id: string;
  title?: string;
  snippet?: string;
  locator: { url?: string; start_seconds?: number; end_seconds?: number };
  facets?: { conference?: string; conference_slug?: string; year?: number; speakers?: string[]; event_label?: string | null };
  youtube_id: string | null;
  thumbnail_url: string | null;
}
interface Answer {
  answer: string | null;
  citations: Citation[];
  matched: number | null;
  allowance: Allowance;
}

export interface SearchFilters { conference?: string; year?: number; speaker?: string }

/** What a failed search looks like on the page. */
export type SearchProblem =
  | { kind: 'allowance'; limit: number }
  | { kind: 'funds'; balance: string }
  | { kind: 'unavailable' }
  | { kind: 'invalid'; message: string }
  | { kind: 'error'; message: string };

/** m:ss, or h:mm:ss from an hour on. */
export function formatTimestamp(seconds: number | undefined): string | null {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) return null;
  const s = Math.floor(seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}`;
}

/** The share URL's query for a search. */
export function shareQuery(question: string, filters: SearchFilters): string {
  const params = new URLSearchParams();
  params.set('q', question);
  if (filters.conference) params.set('conference', filters.conference);
  if (filters.year !== undefined) params.set('year', String(filters.year));
  if (filters.speaker) params.set('speaker', filters.speaker);
  return `?${params.toString()}`;
}

/** The search a share URL describes (q and filters), or null without `q`. */
export function parseShareQuery(search: string): { question: string; filters: SearchFilters } | null {
  const params = new URLSearchParams(search);
  const question = (params.get('q') ?? '').trim();
  if (!question) return null;
  const year = Number(params.get('year'));
  return {
    question,
    filters: {
      ...(params.get('conference') && { conference: params.get('conference')! }),
      ...(Number.isInteger(year) && year > 0 && { year }),
      ...(params.get('speaker') && { speaker: params.get('speaker')! }),
    },
  };
}

/** The sign-in link that returns here (the server allowlists the path). */
export function signInHref(returnTo: string): string {
  return `/api/auth/login?returnTo=${encodeURIComponent(returnTo)}`;
}

/** The page's reading of a non-200 search answer. */
export function problemOf(status: number, body: Record<string, unknown> | null): SearchProblem {
  if (status === 402 && body?.code === 'web_allowance_reached') {
    return { kind: 'allowance', limit: Number(body.limit) || 0 };
  }
  if (status === 402 && typeof body?.type === 'string' && body.type.endsWith('/insufficient-balance')) {
    return { kind: 'funds', balance: typeof body.balance_usd === 'string' ? body.balance_usd : '0.00' };
  }
  // #52: the allowance could not be read (Redis); a retry, never the sign-in card.
  if (status === 503 || body?.code === 'web_allowance_unavailable') return { kind: 'unavailable' };
  if (status === 400) {
    const errors = Array.isArray(body?.errors) ? (body!.errors as Array<{ message?: string }>).map(e => e.message).filter(Boolean) : [];
    return { kind: 'invalid', message: errors.length ? errors.join(' ') : String(body?.detail ?? 'The search is not valid.') };
  }
  if (status === 429) return { kind: 'error', message: 'Too many searches in a minute. Wait a moment and try again.' };
  return { kind: 'error', message: 'The search did not complete. Try again.' };
}

function setMeta(name: string, content: string, attribute: 'name' | 'property' = 'property'): void {
  let tag = document.head.querySelector<HTMLMetaElement>(`meta[${attribute}="${name}"]`);
  if (!tag) {
    tag = document.createElement('meta');
    tag.setAttribute(attribute, name);
    document.head.appendChild(tag);
  }
  tag.setAttribute('content', content);
}

/** The answer's Markdown: the theme has no typography plugin, so elements are styled here (as in channels/chat). */
const MARKDOWN: React.ComponentProps<typeof ReactMarkdown>['components'] = {
  p: ({ children }) => <p className="mb-3 last:mb-0">{children}</p>,
  ul: ({ children }) => <ul className="mb-3 list-disc pl-5">{children}</ul>,
  ol: ({ children }) => <ol className="mb-3 list-decimal pl-5">{children}</ol>,
  li: ({ children }) => <li className="mb-1">{children}</li>,
  strong: ({ children }) => <strong className="font-semibold">{children}</strong>,
  code: ({ children }) => <code className="rounded bg-background px-1 py-0.5 text-sm">{children}</code>,
  a: ({ href, children }) => <a href={href} className="text-primary hover:underline" target="_blank" rel="noopener noreferrer">{children}</a>,
};

const linkClass = 'font-medium text-primary underline-offset-4 hover:underline';
const fieldClass = 'w-full rounded-lg border border-border bg-card px-3 py-2 text-base text-foreground placeholder:text-muted-foreground focus:outline-2 focus:outline-primary sm:text-sm';

const PublicSearchPage: React.FC<PublicSearchPageProps> = ({ slug, pagePath, isAuthenticated, isAuthLoading, authenticatedFetch }) => {
  const [meta, setMetaState] = useState<Meta | null>(null);
  const [metaFailed, setMetaFailed] = useState(false);
  const [question, setQuestion] = useState('');
  const [filters, setFilters] = useState<SearchFilters>({});
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [problem, setProblem] = useState<SearchProblem | null>(null);
  const [loading, setLoading] = useState(false);
  const [allowance, setAllowance] = useState<Allowance | null>(null);
  const ranFromUrl = useRef(false);

  const apiFetch = useCallback(
    (url: string, options?: RequestInit) => (isAuthenticated ? authenticatedFetch(url, options) : fetch(url, { ...options, credentials: 'same-origin' })),
    [isAuthenticated, authenticatedFetch]
  );

  useEffect(() => {
    if (isAuthLoading) return;
    let cancelled = false;
    apiFetch(`/api/public/search/${encodeURIComponent(slug)}/meta`)
      .then(async res => {
        if (!res.ok) throw new Error(`meta ${res.status}`);
        const body = (await res.json()) as Meta;
        if (cancelled) return;
        setMetaState(body);
        // A shared link's search may answer first; its allowance is newer than this one.
        setAllowance(prev => prev ?? body.allowance);
        document.title = `${body.title} — llmexpert.io`;
        setMeta('og:title', `${body.title} — llmexpert.io`);
        setMeta('og:description', `${body.tagline}. Answers cite each talk, with a link to the second it was said.`);
        setMeta('description', `${body.tagline}. Answers cite each talk, with a link to the second it was said.`, 'name');
      })
      .catch(error => {
        logger.warn('public search meta failed', error);
        if (!cancelled) setMetaFailed(true);
      });
    return () => { cancelled = true; };
  }, [slug, isAuthLoading, apiFetch]);

  const search = useCallback(async (q: string, f: SearchFilters, updateUrl = true) => {
    const text = q.trim();
    if (!text) return;
    setQuestion(text);
    setFilters(f);
    setLoading(true);
    setProblem(null);
    if (updateUrl) window.history.pushState({}, '', `${pagePath}${shareQuery(text, f)}`);
    try {
      const hasFilters = f.conference !== undefined || f.year !== undefined || (f.speaker ?? '') !== '';
      const res = await apiFetch(`/api/public/search/${encodeURIComponent(slug)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question: text, ...(hasFilters && { filters: f }) }),
      });
      const body = await res.json().catch(() => null);
      if (res.ok) {
        setAnswer(body as Answer);
        setAllowance((body as Answer).allowance);
      } else {
        setAnswer(null);
        setProblem(problemOf(res.status, body));
        // Both 402s mean no free search is left today: say so, whatever an earlier read said.
        if (res.status === 402 && body?.code === 'web_allowance_reached') {
          setAllowance({ kind: 'anon', limit: Number(body.limit) || 0, remaining: 0 });
        } else if (res.status === 402) {
          setAllowance(a => ({ kind: 'account', limit: a?.limit ?? 0, remaining: 0 }));
        }
      }
    } catch (error) {
      logger.warn('public search failed', error);
      setAnswer(null);
      setProblem({ kind: 'error', message: 'The search did not complete. Check your connection and try again.' });
    } finally {
      setLoading(false);
    }
  }, [apiFetch, pagePath, slug]);

  // A shared link (/talks?q=…) runs once, after the session is known.
  useEffect(() => {
    if (isAuthLoading || ranFromUrl.current) return;
    ranFromUrl.current = true;
    const shared = parseShareQuery(window.location.search);
    if (shared) void search(shared.question, shared.filters, false);
  }, [isAuthLoading, search]);

  const returnTo = `${pagePath}${window.location.search.replace(/[?&]state_token=[^&]*/, '')}`;
  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    void search(question, filters);
  };
  const conferenceLabel = (s: string | undefined) => meta?.conferences?.find(c => c.slug === s)?.label ?? s;

  return (
    <div className="min-h-screen bg-background text-foreground">
      <header className="border-b border-border">
        <div className="mx-auto flex max-w-5xl items-center justify-between gap-4 px-4 py-3 sm:px-6">
          <a href="/" aria-label="llmexpert.io home"><BrandLockup /></a>
          {isAuthenticated
            ? <a className={linkClass} href="/dashboard">Dashboard</a>
            : <a className={linkClass} href={signInHref(returnTo)}>Sign in</a>}
        </div>
      </header>

      <main className="mx-auto max-w-5xl px-4 py-8 sm:px-6 sm:py-12">
        <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">{meta?.title ?? 'Search'}</h1>
        <p className="mt-2 text-base text-muted-foreground sm:text-lg">
          {meta ? `${meta.tagline}. Answers cite each talk and open the video at the second it was said.` : metaFailed ? 'Search is unavailable right now.' : ' '}
        </p>

        {meta?.conferences && meta.conferences.length > 0 && (
          <ul className="mt-4 flex flex-wrap gap-2" aria-label="Conferences">
            {meta.conferences.map(c => {
              const active = filters.conference === c.slug;
              return (
                <li key={c.slug}>
                  <button
                    type="button"
                    aria-pressed={active}
                    onClick={() => setFilters(f => ({ ...f, conference: active ? undefined : c.slug }))}
                    className={`rounded-full border px-3 py-1 text-sm ${active ? 'border-primary bg-primary text-primary-foreground' : 'border-border bg-card text-foreground hover:border-primary'}`}
                  >
                    {c.label} <span className={active ? '' : 'text-muted-foreground'}>{c.count}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}

        <form onSubmit={submit} className="mt-6 space-y-3" role="search">
          <label htmlFor="question" className="sr-only">Your question</label>
          <div className="flex flex-col gap-2 sm:flex-row">
            <input
              id="question"
              className={fieldClass}
              value={question}
              maxLength={4000}
              placeholder="Ask a question about the talks"
              onChange={e => setQuestion(e.target.value)}
            />
            <button
              type="submit"
              disabled={loading || !question.trim()}
              className="rounded-lg bg-primary px-4 py-2 text-base font-semibold text-primary-foreground disabled:opacity-50 sm:text-sm"
            >
              {loading ? 'Searching…' : 'Search'}
            </button>
          </div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            <div>
              <label htmlFor="conference" className="mb-1 block text-sm text-muted-foreground">Conference</label>
              <select
                id="conference"
                className={fieldClass}
                value={filters.conference ?? ''}
                onChange={e => setFilters(f => ({ ...f, conference: e.target.value || undefined }))}
              >
                <option value="">All conferences</option>
                {meta?.conferences?.map(c => <option key={c.slug} value={c.slug}>{c.label}</option>)}
              </select>
            </div>
            <div>
              <label htmlFor="year" className="mb-1 block text-sm text-muted-foreground">Year</label>
              <select
                id="year"
                className={fieldClass}
                value={filters.year ?? ''}
                onChange={e => setFilters(f => ({ ...f, year: e.target.value ? Number(e.target.value) : undefined }))}
              >
                <option value="">Any year</option>
                {meta?.years?.map(y => <option key={y} value={y}>{y}</option>)}
              </select>
            </div>
            <div>
              <label htmlFor="speaker" className="mb-1 block text-sm text-muted-foreground">Speaker</label>
              <input
                id="speaker"
                className={fieldClass}
                value={filters.speaker ?? ''}
                maxLength={200}
                placeholder="Part of a name"
                onChange={e => setFilters(f => ({ ...f, speaker: e.target.value || undefined }))}
              />
            </div>
          </div>
          {allowance && allowance.remaining !== null && (
            <p className="text-sm text-muted-foreground" data-testid="allowance">
              {allowance.remaining > 0
                ? `${allowance.remaining} free search${allowance.remaining === 1 ? '' : 'es'} left today`
                : allowance.kind === 'account' ? 'Free searches used today; each search now costs $0.02 from your balance' : 'No free searches left today'}
            </p>
          )}
        </form>

        {!answer && !problem && !loading && meta && meta.example_questions.length > 0 && (
          <section className="mt-8" aria-label="Example questions">
            <h2 className="text-sm font-medium text-muted-foreground">Try one</h2>
            <ul className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
              {meta.example_questions.map(q => (
                <li key={q}>
                  <button type="button" onClick={() => void search(q, filters)} className="w-full rounded-lg border border-border bg-card p-3 text-left text-sm hover:border-primary">
                    {q}
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}

        {problem && (
          <section className="mt-8 rounded-xl border border-border bg-card p-5" role="alert" data-testid="problem">
            {problem.kind === 'allowance' && (
              <>
                <p className="font-semibold">You&apos;ve used today&apos;s {problem.limit} free searches.</p>
                <p className="mt-1 text-muted-foreground">Sign in or create a free account: $5 of credit and 20 free searches a day.</p>
                <a href={signInHref(returnTo)} className="mt-4 inline-block rounded-lg bg-primary px-4 py-2 font-semibold text-primary-foreground">Sign in or create an account</a>
              </>
            )}
            {problem.kind === 'funds' && (
              <>
                <p className="font-semibold">Your balance is ${problem.balance}.</p>
                <p className="mt-1 text-muted-foreground">Today&apos;s free searches are used; each search costs $0.02.</p>
                <a href="/settings/billing" className="mt-4 inline-block rounded-lg bg-primary px-4 py-2 font-semibold text-primary-foreground">Top up</a>
              </>
            )}
            {problem.kind === 'unavailable' && (
              <p>
                Search is briefly unavailable. Try again in a moment.{' '}
                <button type="button" className={linkClass} onClick={() => void search(question, filters, false)}>Retry</button>
              </p>
            )}
            {(problem.kind === 'invalid' || problem.kind === 'error') && (
              <p>
                {problem.message}{' '}
                {problem.kind === 'error' && <button type="button" className={linkClass} onClick={() => void search(question, filters, false)}>Retry</button>}
              </p>
            )}
          </section>
        )}

        {answer && (
          <section className="mt-8" aria-label="Answer" data-testid="answer">
            {answer.matched !== null && (
              <p className="mb-2 text-sm text-muted-foreground">Searched {answer.matched} matching talk{answer.matched === 1 ? '' : 's'}</p>
            )}
            {answer.answer === null ? (
              <p className="rounded-xl border border-border bg-card p-5">No talk matches these filters. Nothing was charged; try fewer filters.</p>
            ) : (
              <div className="rounded-xl border border-border bg-card p-5 text-base leading-relaxed text-foreground">
                <ReactMarkdown remarkPlugins={[remarkGfm]} components={MARKDOWN}>{answer.answer}</ReactMarkdown>
              </div>
            )}
            {answer.citations.length > 0 && (
              <ol className="mt-6 space-y-3" aria-label="Sources">
                {answer.citations.map(c => {
                  const at = formatTimestamp(c.locator.start_seconds);
                  const facts = [conferenceLabel(c.facets?.conference_slug) ?? c.facets?.conference, c.facets?.year, (c.facets?.speakers ?? []).join(', ')]
                    .filter(v => v !== undefined && v !== null && v !== '');
                  return (
                    <li key={`${c.source_id}-${c.locator.start_seconds ?? ''}`} className="flex gap-3 rounded-xl border border-border bg-card p-3 sm:gap-4 sm:p-4">
                      {c.thumbnail_url && (
                        <img src={c.thumbnail_url} alt="" loading="lazy" width={160} height={90} className="h-[68px] w-[120px] shrink-0 rounded-md object-cover sm:h-[90px] sm:w-[160px]" />
                      )}
                      <div className="min-w-0">
                        <p className="font-medium">{c.title ?? 'A talk'}</p>
                        {facts.length > 0 && <p className="text-sm text-muted-foreground">{facts.join(' · ')}</p>}
                        {c.snippet && <p className="mt-1 line-clamp-3 text-sm">{c.snippet}</p>}
                        {c.locator.url && (
                          <a className={`${linkClass} mt-1 inline-block text-sm`} href={c.locator.url} target="_blank" rel="noopener noreferrer">
                            {at ? `Open at ${at}` : 'Open the video'}
                          </a>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ol>
            )}
          </section>
        )}
      </main>
    </div>
  );
};

export default PublicSearchPage;
