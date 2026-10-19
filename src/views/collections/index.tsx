import React, { useState, useEffect } from 'react';
import { UserProfileResponse } from '@/types/api';
import { Heading, Subheading } from '@/components/heading';
import { Text } from '@/components/text';
import { Badge } from '@/components/badge';
import { Button } from '@/components/button';
import { Table, TableHead, TableRow, TableHeader, TableBody, TableCell } from '@/components/table';
import { PageLoader } from '@/components/loading';
import { createLogger } from '../../utils/logger';

const logger = createLogger('COLLECTIONS');

/**
 * Issue #14 — the API Transcriptions page (route /collections; renamed from "Collections" by the owner, R1).
 *
 * A READER of `GET /api/collections`: the signed-in user's collections created through the
 * Transcription API (channels rows with kind = 'collection'), kept apart from YouTube channels.
 * No detail page and no actions: a collection's lifecycle belongs to the API.
 *
 * "Queries (charged)" counts the flat-fee rows the /v1 query path writes. A query answered
 * without a fee being charged is not in it (issue #14 §2.3, R3).
 *
 * As on the Knowledge page, `collections === null` means NOT LOADED and is never rendered as
 * an empty list.
 */

interface CollectionIngest {
  status: string;
  videosAccepted: number;
  videosCompleted: number;
  videosFailed: number;
  jobCount: number;
  updatedAt: string;
}

interface CollectionRow {
  id: string;
  title: string;
  createdAt: string;
  sourcesCount: number;
  ingest: CollectionIngest | null;
  price_usd: string;
  price_usd_micros: number;
  credited_usd: string;
  credited_usd_micros: number;
  queryCount: number;
}

interface CollectionsPageProps {
  authenticatedFetch: (url: string, options?: RequestInit) => Promise<Response>;
  user?: UserProfileResponse['user'] | null;
}

const statusColor = (status: string): 'lime' | 'amber' | 'red' | 'sky' | 'zinc' => {
  switch (status) {
    case 'completed':
      return 'lime';
    case 'partial':
      return 'amber';
    case 'failed':
      return 'red';
    case 'expanding':
    case 'queued':
    case 'processing':
      return 'sky';
    default:
      return 'zinc';
  }
};

const formatDate = (iso: string): string => {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString();
};

const CollectionsPage: React.FC<CollectionsPageProps> = ({ authenticatedFetch, user: initialUser }) => {
  const [user, setUser] = useState<UserProfileResponse['user'] | null>(initialUser || null);
  const [userLoadFailed, setUserLoadFailed] = useState(false);

  const [collections, setCollections] = useState<CollectionRow[] | null>(null);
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

  const fetchCollections = async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await authenticatedFetch('/api/collections');

      if (!response.ok) {
        setError(`API transcriptions request failed (${response.status})`);
        return;
      }

      const body = await response.json();
      const data = body?.data;

      // A 200 with a malformed body is a FAILURE, not an empty list.
      if (!Array.isArray(data?.collections)) {
        setError('The API transcriptions response was malformed.');
        return;
      }

      setCollections(data.collections);
    } catch (err) {
      logger.error('Error fetching collections', err);
      setError('The API transcriptions request could not be completed.');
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
    fetchCollections();
  }, []);

  if (!user) {
    if (userLoadFailed) {
      return <div className="error">Failed to load user data. Please refresh the page.</div>;
    }
    return <PageLoader message="Loading your API transcriptions..." />;
  }

  return (
    <>
      <div className="mb-6">
        <Heading level={1}>API Transcriptions</Heading>
        <Text className="mt-1">
          What you transcribed through the Transcription API, with ingest status, spend and query count.
        </Text>
      </div>

      {loading && <PageLoader message="Loading your API transcriptions..." />}

      {!loading && error && (
        <div
          data-testid="collections-error"
          className="rounded-lg border border-red-200 bg-red-50 p-6 dark:border-red-900 dark:bg-red-950"
        >
          <Subheading level={2}>Could not load your API transcriptions</Subheading>
          <Text className="mt-1">
            {error} This is a loading failure — it does <strong>not</strong> mean you have no API transcriptions.
          </Text>
          <div className="mt-4">
            <Button onClick={() => fetchCollections()}>Retry</Button>
          </div>
        </div>
      )}

      {!loading && !error && collections && collections.length === 0 && (
        <div
          data-testid="collections-empty"
          className="rounded-lg border border-dashed border-zinc-950/10 p-10 text-center dark:border-white/10"
        >
          <Text>You have no API transcriptions yet. They are created through the Transcription API.</Text>
        </div>
      )}

      {!loading && !error && collections && collections.length > 0 && (
        <Table>
          <TableHead>
            <TableRow>
              <TableHeader>Title</TableHeader>
              <TableHeader>Created</TableHeader>
              <TableHeader>Sources</TableHeader>
              <TableHeader>Ingest status</TableHeader>
              <TableHeader>Price paid</TableHeader>
              <TableHeader>Credited</TableHeader>
              <TableHeader>Queries (charged)</TableHeader>
            </TableRow>
          </TableHead>
          <TableBody>
            {collections.map((collection) => (
              <TableRow key={collection.id} data-testid="collection-row">
                <TableCell className="font-medium">{collection.title}</TableCell>
                <TableCell>{formatDate(collection.createdAt)}</TableCell>
                <TableCell>{collection.sourcesCount}</TableCell>
                <TableCell>
                  {collection.ingest ? (
                    <div className="flex items-center gap-2">
                      <Badge color={statusColor(collection.ingest.status)}>{collection.ingest.status}</Badge>
                      <span className="text-xs/5 text-zinc-500 dark:text-zinc-400">
                        {collection.ingest.videosCompleted}/{collection.ingest.videosAccepted} completed
                      </span>
                    </div>
                  ) : (
                    <span className="text-zinc-500 dark:text-zinc-400">no ingest job</span>
                  )}
                </TableCell>
                <TableCell>${collection.price_usd}</TableCell>
                <TableCell>${collection.credited_usd}</TableCell>
                <TableCell>{collection.queryCount}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </>
  );
};

export default CollectionsPage;
