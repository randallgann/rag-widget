import React, { useState, useEffect } from 'react';
import { UserProfileResponse } from '@/types/api';
import { Heading, Subheading } from '@/components/heading';
import { Text } from '@/components/text';
import { Badge } from '@/components/badge';
import { Button } from '@/components/button';
import { Link } from '@/components/link';
import { Divider } from '@/components/divider';
import { PageLoader } from '@/components/loading';
import { createLogger } from '../../utils/logger';

const logger = createLogger('KNOWLEDGE');

/**
 * KC-23 — the Knowledge Overview page.
 *
 * This page is a READER of `GET /api/overview` (KC-20) and nothing else. It renders the
 * ownership tree the milestone materialized: each knowledge context (a channel + the widgets
 * bound to it), plus the standalone widgets that belong to no channel.
 *
 * Two rules are load-bearing here:
 *
 *  1. It NEVER derives an identity. A channel the 013/014 backfill could not reach reports
 *     `contextId: null`; we say "identity not yet materialized" and show nothing else. Computing
 *     a plausible-looking id would make a broken row look healthy (D-05 / INV-KC).
 *
 *  2. A FAILED FETCH IS NOT AN EMPTY ESTATE. `overview === null` means "not loaded" and is never
 *     rendered as "you own nothing yet" — the two states are visually and semantically distinct.
 *     An empty list that reads as a clean result is this milestone's signature defect (T-25-17).
 *
 * It ships in the browser bundle, so it imports NO server-side module (Sequelize / db/models /
 * services/context) — see T-25-20.
 */

interface OverviewWidget {
  id: string;
  name: string;
  type: string;
  status: string;
}

interface OverviewContext {
  knowledgeContextId: string | null;
  contextId: string | null;
  displayName: string;
  channel: {
    id: string;
    name: string;
    videoCount: number;
    status: string;
  };
  widgets: OverviewWidget[];
}

interface OverviewStandaloneWidget {
  id: string;
  name: string;
  slug: string | null;
  contentSourceCount: number;
}

interface OverviewData {
  contexts: OverviewContext[];
  standaloneWidgets: OverviewStandaloneWidget[];
  counts: {
    channels: number;
    widgets: number;
    standaloneWidgets: number;
    videos: number;
  };
}

interface KnowledgePageProps {
  authenticatedFetch: (url: string, options?: RequestInit) => Promise<Response>;
  user?: UserProfileResponse['user'] | null;
}

const KnowledgePage: React.FC<KnowledgePageProps> = ({ authenticatedFetch, user: initialUser }) => {
  const [user, setUser] = useState<UserProfileResponse['user'] | null>(initialUser || null);
  const [userLoadFailed, setUserLoadFailed] = useState(false);

  // `null` means NOT LOADED. It must never be initialized to empty arrays — that single line
  // would render a failed fetch as a clean, empty estate.
  const [overview, setOverview] = useState<OverviewData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  // Fetch user profile if not available (CLAUDE.md lazy-loaded-page auth pattern)
  const fetchUserProfile = async (): Promise<UserProfileResponse['user']> => {
    try {
      const response = await authenticatedFetch('/api/auth/profile');

      if (!response.ok) {
        throw new Error(`Failed to fetch user profile: ${response.status} ${response.statusText}`);
      }

      const data = await response.json();

      // Handle different response formats from profile endpoint
      if (data.data && data.data.user) {
        return data.data.user;
      } else if (data.data) {
        return data.data;
      } else if (data.user) {
        return data.user;
      } else {
        throw new Error('Invalid user profile data structure');
      }
    } catch (err) {
      logger.error('Error fetching user profile', err);
      throw err;
    }
  };

  const fetchOverview = async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await authenticatedFetch('/api/overview');

      if (!response.ok) {
        setError(`Overview request failed (${response.status})`);
        return;
      }

      const body = await response.json();
      const data = body?.data;

      // A 200 with a malformed body is a FAILURE, not an empty estate.
      if (!Array.isArray(data?.contexts) || !Array.isArray(data?.standaloneWidgets)) {
        setError('The overview response was malformed.');
        return;
      }

      setOverview({
        contexts: data.contexts,
        standaloneWidgets: data.standaloneWidgets,
        counts: data.counts || { channels: 0, widgets: 0, standaloneWidgets: 0, videos: 0 },
      });
    } catch (err) {
      logger.error('Error fetching knowledge overview', err);
      setError('The overview request could not be completed.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!user) {
      fetchUserProfile()
        .then((userData) => {
          setUser(userData);
        })
        .catch((err) => {
          logger.error('Failed to fetch user profile', err);
          setUserLoadFailed(true);
        });
    }
  }, []);

  useEffect(() => {
    fetchOverview();
  }, []);

  if (!user) {
    if (userLoadFailed) {
      return <div className="error">Failed to load user data. Please refresh the page.</div>;
    }
    return <PageLoader message="Loading your knowledge overview..." />;
  }

  return (
    <>
      <div className="mb-6">
        <Heading level={1}>Knowledge</Heading>
        <Text className="mt-1">
          Everything you own: your knowledge sources, the chat surfaces built on them, and how they connect.
        </Text>
      </div>

      {loading && <PageLoader message="Loading your knowledge overview..." />}

      {/* The error branch RETURNS the error panel. It must never fall through to the empty state. */}
      {!loading && error && (
        <div
          data-testid="overview-error"
          className="rounded-lg border border-red-200 bg-red-50 p-6 dark:border-red-900 dark:bg-red-950"
        >
          <Subheading level={2}>Could not load your knowledge overview</Subheading>
          <Text className="mt-1">
            {error} This is a loading failure — it does <strong>not</strong> mean your estate is empty.
          </Text>
          <div className="mt-4">
            <Button onClick={() => fetchOverview()}>Retry</Button>
          </div>
        </div>
      )}

      {!loading && !error && overview && (
        <>
          <div
            data-testid="counts-strip"
            className="mb-8 grid grid-cols-2 gap-4 sm:grid-cols-4"
          >
            <div className="rounded-lg border border-zinc-950/10 p-4 dark:border-white/10">
              <Text>Channels</Text>
              <Heading level={2}>{overview.counts.channels}</Heading>
            </div>
            <div className="rounded-lg border border-zinc-950/10 p-4 dark:border-white/10">
              <Text>Widgets</Text>
              <Heading level={2}>{overview.counts.widgets}</Heading>
            </div>
            <div className="rounded-lg border border-zinc-950/10 p-4 dark:border-white/10">
              <Text>Standalone widgets</Text>
              <Heading level={2}>{overview.counts.standaloneWidgets}</Heading>
            </div>
            <div className="rounded-lg border border-zinc-950/10 p-4 dark:border-white/10">
              <Text>Videos</Text>
              <Heading level={2}>{overview.counts.videos}</Heading>
            </div>
          </div>

          {overview.contexts.length === 0 && overview.standaloneWidgets.length === 0 && (
            <div
              data-testid="empty-estate"
              className="rounded-lg border border-dashed border-zinc-950/10 p-10 text-center dark:border-white/10"
            >
              <Subheading level={2}>You have no channels or widgets yet</Subheading>
              <Text className="mt-1">
                Add a YouTube channel as a knowledge source, or create a widget to chat with your own content.
              </Text>
              <div className="mt-4 flex justify-center gap-3">
                <Button href="/channels/new">Add a channel</Button>
                <Button outline href="/widgets?create=true">
                  Create a widget
                </Button>
              </div>
            </div>
          )}

          {overview.contexts.length > 0 && (
            <section className="mb-10">
              <Subheading level={2}>Knowledge contexts</Subheading>
              <Text className="mt-1">
                Each context is a knowledge source and the chat surfaces built on it.
              </Text>
              <Divider className="my-4" />

              <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
                {overview.contexts.map((context) => (
                  <div
                    key={context.channel.id}
                    data-testid="context-card"
                    className="rounded-lg border border-zinc-950/10 p-5 dark:border-white/10"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <Link
                        href={`/channels/${context.channel.id}`}
                        className="text-base/6 font-semibold text-zinc-950 hover:underline dark:text-white"
                      >
                        {context.displayName}
                      </Link>
                      <Badge color={context.channel.status === 'active' ? 'lime' : 'zinc'}>
                        {context.channel.status}
                      </Badge>
                    </div>

                    <Text className="mt-1">{context.channel.videoCount} videos</Text>

                    {/* Identity — STORED, never computed. */}
                    <div className="mt-2">
                      {context.contextId ? (
                        <Text className="font-mono text-xs/5">{context.contextId}</Text>
                      ) : (
                        <Text className="text-xs/5 italic">identity not yet materialized</Text>
                      )}
                    </div>

                    <Divider className="my-4" soft />

                    {context.widgets.length > 0 ? (
                      <div className="flex flex-wrap gap-2">
                        {context.widgets.map((widget) => (
                          <Link
                            key={widget.id}
                            href={`/widgets/${widget.id}`}
                            className="inline-flex items-center gap-x-1.5 rounded-md bg-zinc-100 px-2 py-1 text-xs/5 font-medium text-zinc-700 hover:bg-zinc-200 dark:bg-white/10 dark:text-zinc-200"
                          >
                            {widget.name}
                          </Link>
                        ))}
                      </div>
                    ) : (
                      <Text>No widgets yet — this channel has no chat surface.</Text>
                    )}

                    <div className="mt-4">
                      <Button
                        outline
                        href={`/widgets?create=true&channel=${context.channel.id}`}
                      >
                        Create a widget for this channel
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}

          {overview.standaloneWidgets.length > 0 && (
            <section>
              <Subheading level={2}>Standalone widgets</Subheading>
              <Text className="mt-1">
                Chat surfaces built on uploaded content rather than a channel.
              </Text>
              <Divider className="my-4" />

              <ul className="divide-y divide-zinc-950/5 dark:divide-white/5">
                {overview.standaloneWidgets.map((widget) => (
                  <li
                    key={widget.id}
                    data-testid="standalone-widget"
                    className="flex items-center justify-between gap-4 py-3"
                  >
                    <div>
                      <Link
                        href={`/widgets/${widget.id}`}
                        className="text-sm/6 font-medium text-zinc-950 hover:underline dark:text-white"
                      >
                        {widget.name}
                      </Link>
                      {widget.slug && <Text className="font-mono text-xs/5">{widget.slug}</Text>}
                    </div>
                    {/* `contentSourceCount || '—'` would hide a real 0 here. It renders as 0. */}
                    <Text>{widget.contentSourceCount} sources</Text>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}
    </>
  );
};

export default KnowledgePage;
