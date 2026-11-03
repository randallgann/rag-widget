import { Request, Response, NextFunction } from 'express';
import Channel from '../../../db/models/Channel';
import ApiKeyChannel from '../../../db/models/ApiKeyChannel';
import KnowledgeContext from '../../../db/models/KnowledgeContext';
import IngestJob from '../../../db/models/IngestJob';
import Video from '../../../db/models/Video';
import sequelize from '../../../config/db';
import { logger } from '../../../config/logger';
import { authorizeCollectionAccess, authorizeCollectionQuery, requireScope } from '../../../services/programmaticApiKey/authorization';
import { programmaticApiKeyService } from '../../../services/programmaticApiKey/programmaticApiKeyService';
import { ingestJobService, AcceptInput, JobCredit } from '../../../services/ingest/ingestJobService';
import { v1QueryService } from '../../../services/v1/v1QueryService';
import { refusePublicSession } from '../../../services/v1/publicCollection';
import {
  computeChannelRefForCreation,
  ensureKnowledgeContext,
  collectionName,
} from '../../../services/context/knowledgeContextResolver';
import { ProgrammaticPrincipal, isSynthesizedPrincipal } from '../../../types/programmaticApi';
import { problems, ProblemFieldError } from '../../middlewares/problemDetails';
import { mapCollection, mapJob } from './mappers';
import { listChannelsOfKind, videoCountsByChannel } from './v1ChannelController';
import { validateCreateChannelBody } from './v1WriteController';

/**
 * The /v1 collections façade (Transcription API, T1-P3). A collection is a channels row
 * with kind='collection'; everything that costs money (expansion, pricing, budget,
 * debit, refunds) lives in ingestJobService. This controller authorizes, validates
 * shapes and maps responses. Collection NAMES still come only from the knowledge-context
 * resolver (collectionName), never from here.
 */

const MAX_QUERY_LENGTH = 4000;

/** Stamp the key's last use. A synthesized principal (x402, web) has no key row, so nothing to stamp. */
function recordUsageQuietly(principal: ProgrammaticPrincipal, ip?: string): void {
  if (isSynthesizedPrincipal(principal)) return;
  programmaticApiKeyService.recordUsage(principal.keyId, ip).catch(err => {
    logger.warn(`Failed to record key usage: ${err.message}`);
  });
}

/** authorizeChannelAccess, then 404 unless the row is a collection (ruling 2). */
const authorizeCollection = authorizeCollectionAccess;

/**
 * Create the collection row, its knowledge_contexts registry row (origin 'collection'),
 * the FK, the key's allowlist entry and the collection's first collection token (T3) in
 * ONE transaction, like createChannel. The token's plaintext exists only in the return
 * value: the caller sends it once, or drops it when the collection is not kept (its row
 * cascades with the collection).
 */
export async function createCollectionRow(
  principal: ProgrammaticPrincipal,
  title: string
): Promise<{ collection: Channel; collectionToken: string }> {
  return sequelize.transaction(async (t) => {
    const created = await Channel.create({
      name: title,
      userId: principal.ownerUserId,
      kind: 'collection',
      status: 'active',
      channelType: 'public',
      config: { createdVia: 'v1', totalProcessed: 0, processingStatus: 'idle' }
    }, { transaction: t });

    const ref = await computeChannelRefForCreation(created, t);
    const kc = await ensureKnowledgeContext(
      { userId: ref.userId, contextId: ref.contextId, origin: 'collection', displayName: created.name },
      t,
    );

    await created.update({
      contextId: ref.contextId,
      qdrantCollectionName: collectionName(ref, 'default'),
      knowledgeContextId: kc.id,
    }, { transaction: t });

    // A synthesized principal (R1) has no key row to allowlist; it owns by user id.
    if (!principal.allChannels && !isSynthesizedPrincipal(principal)) {
      await ApiKeyChannel.create({ apiKeyId: principal.keyId, channelId: created.id }, { transaction: t });
    }
    // Lazy: keeps the token model out of this controller's import graph until it is used.
    const { collectionTokenService } = await import('../../../services/x402/collectionTokenService');
    const { token } = await collectionTokenService.mint(created.id, t);
    return { collection: created, collectionToken: token };
  });
}

/**
 * Undo createCollectionRow — ONLY for a collection verified, under its row lock, to hold
 * no ingest job and no video. An exception from accept is never taken as proof that
 * nothing committed: deleting a collection with committed work would cascade its jobs
 * and videos away while the wallet charge remained. Returns whether it deleted.
 */
async function deleteCollectionIfEmpty(channel: Channel): Promise<boolean> {
  return sequelize.transaction(async (t) => {
    // FOR UPDATE conflicts with the FK lock an in-flight ingest insert takes on this row,
    // so a concurrent accept either finishes first (and is counted) or fails its FK check.
    const locked = await Channel.findOne({ where: { id: channel.id }, transaction: t, lock: t.LOCK.UPDATE });
    if (!locked) {
      return false;
    }
    const [jobs, videos] = await Promise.all([
      IngestJob.count({ where: { channelId: channel.id }, transaction: t }),
      Video.count({ where: { channelId: channel.id }, transaction: t }),
    ]);
    if (jobs > 0 || videos > 0) {
      logger.warn(`Keeping collection ${channel.id}: it holds ${jobs} job(s) and ${videos} video(s)`);
      return false;
    }
    // ApiKeyChannel rows cascade with the channel; the registry row would not
    // (ON DELETE SET NULL points the other way), so remove it explicitly. Its
    // context_id is this channel's own id, so nothing else can share it.
    await Channel.destroy({ where: { id: channel.id }, transaction: t });
    if (locked.knowledgeContextId) {
      await KnowledgeContext.destroy({ where: { id: locked.knowledgeContextId }, transaction: t });
    }
    return true;
  });
}

export function cleanupQuietly(channel: Channel, why: string): Promise<void> {
  return deleteCollectionIfEmpty(channel).then(() => undefined).catch(cleanupError => {
    logger.error(
      `transcribe: could not clean up collection ${channel.id} (${why}): ` +
      `${cleanupError instanceof Error ? cleanupError.message : cleanupError}`
    );
  });
}

export function sourceInput(body: unknown): AcceptInput {
  const b = (body ?? {}) as Record<string, unknown>;
  const input: AcceptInput = {};
  for (const field of ['url', 'channel_url', 'quote_id', 'language'] as const) {
    if (b[field] !== undefined) {
      if (typeof b[field] !== 'string') {
        throw problems.badRequest('Request body failed validation.', [{ field, message: `${field} must be a string` }]);
      }
      input[field] = b[field] as string;
    }
  }
  for (const field of ['urls', 'channel_urls'] as const) {
    if (b[field] !== undefined) {
      if (!Array.isArray(b[field]) || (b[field] as unknown[]).some(u => typeof u !== 'string')) {
        throw problems.badRequest('Request body failed validation.', [{ field, message: `${field} must be an array of strings` }]);
      }
      input[field] = b[field] as string[];
    }
  }
  if (b.max_videos_per_channel !== undefined) {
    input.max_videos_per_channel = b.max_videos_per_channel as number; // range-checked by the service
  }
  if (b.quality !== undefined) {
    input.quality = b.quality as AcceptInput['quality']; // checked by the service
  }
  // issue #27: true is the default, so it is left out and hashes like an absent field (x402 quote cache).
  if (b.exclude_shorts !== undefined && b.exclude_shorts !== true) {
    input.exclude_shorts = b.exclude_shorts as boolean; // type-checked by the service
  }
  if (b.min_duration_seconds !== undefined) {
    input.min_duration_seconds = b.min_duration_seconds as number; // range-checked by the service
  }
  return input;
}

export function validateCollectionQueryBody(body: unknown): { query: string; session_id?: string } {
  const b = (body ?? {}) as Record<string, unknown>;
  const errors: ProblemFieldError[] = [];
  if (typeof b.query !== 'string' || b.query.trim().length === 0) {
    errors.push({ field: 'query', message: 'query is required' });
  } else if (b.query.length > MAX_QUERY_LENGTH) {
    errors.push({ field: 'query', message: `query must be at most ${MAX_QUERY_LENGTH} characters` });
  }
  if (b.session_id !== undefined && typeof b.session_id !== 'string') {
    errors.push({ field: 'session_id', message: 'session_id must be a string' });
  }
  if (errors.length > 0) {
    throw problems.badRequest('Request body failed validation.', errors);
  }
  return { query: b.query as string, ...(b.session_id !== undefined && { session_id: b.session_id as string }) };
}

/** The new collection's title for a transcribe body: the caller's (validated) or a timestamp. */
export function transcribeTitle(body: Record<string, unknown>): string {
  return body.title !== undefined
    ? validateCreateChannelBody({ title: body.title }).title
    : `Transcription ${new Date().toISOString()}`;
}

/** POST /v1/collections (scope: write) — create an empty collection. */
export const createCollection = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const principal = req.principal!;
    requireScope(principal, 'write');
    const { title } = validateCreateChannelBody(req.body);

    const { collection, collectionToken } = await createCollectionRow(principal, title);
    if (!principal.allChannels) {
      principal.allowedChannelIds.push(collection.id);
    }

    recordUsageQuietly(principal, req.ip);
    res.status(201).json({ ...mapCollection(collection, 0), collection_token: collectionToken });
  } catch (error) {
    next(error);
  }
};

/** GET /v1/collections (scope: read) — collections only (ruling 2). */
export const listCollections = listChannelsOfKind('collection', mapCollection);

/** GET /v1/collections/{collectionId} (scope: read) — 404 for a plain channel. */
export const getCollection = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const collection = await authorizeCollection(req.principal!, req.params.collectionId, 'read');
    const counts = await videoCountsByChannel([collection.id]);
    res.json(mapCollection(collection, counts.get(collection.id) || 0));
  } catch (error) {
    next(error);
  }
};

/**
 * POST /v1/quote (scope: read; free) — price an ingest without charging. With
 * collection_id the quote is for that collection (authorized with write, since the
 * caller is about to ingest there) and videos already in it are free.
 */
export const postQuote = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const principal = req.principal!;
    requireScope(principal, 'read');
    const collectionId = (req.body ?? {}).collection_id;
    if (collectionId !== undefined && typeof collectionId !== 'string') {
      throw problems.badRequest('Request body failed validation.', [
        { field: 'collection_id', message: 'collection_id must be a string' }
      ]);
    }
    const collection = collectionId ? await authorizeCollection(principal, collectionId, 'write') : null;

    const quote = await ingestJobService.quote(principal, collection, sourceInput(req.body));
    res.json(quote);
  } catch (error) {
    next(error);
  }
};

/**
 * A returned job's credits (issue #25). Every 202 below answers for committed, charged work, so a
 * failed read gives no credits (logged) rather than a 500 that a client might retry without an
 * Idempotency-Key and be charged again. GET /v1/jobs/{id} charges nothing and keeps the error.
 */
async function creditsOrNone(job: IngestJob): Promise<JobCredit[]> {
  try {
    return await ingestJobService.jobCredits(job);
  } catch (error: unknown) {
    logger.warn(`v1: credits of job ${job.id} could not be read; answering with none: ${error instanceof Error ? error.message : error}`);
    return [];
  }
}

/**
 * POST /v1/collections/{collectionId}/sources (scope: write) — accept an ingest. 202 with
 * the job; 402 (with the quote as problem extensions) comes from the service.
 */
export const addSources = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const principal = req.principal!;
    const collection = await authorizeCollection(principal, req.params.collectionId, 'write');
    const job = await ingestJobService.accept(
      principal,
      collection,
      sourceInput(req.body),
      req.header('Idempotency-Key') || undefined
    );
    recordUsageQuietly(principal, req.ip);
    // accept may return an earlier job for the same Idempotency-Key (issue #25): it answers with
    // that job's credits, as GET would. A fresh job has none and jobCredits reads nothing.
    res.status(202).json(mapJob(job, await creditsOrNone(job)));
  } catch (error) {
    next(error);
  }
};

/**
 * POST /v1/transcribe (scope: write) — one shot: create a collection, then ingest into
 * it. The two are separate transactions by design (accept commits the charge).
 *
 *   - Idempotency-Key already used: return THAT job and ITS collection; create nothing.
 *   - accept rejected (e.g. 402): delete the new collection only if it is verifiably
 *     empty, then rethrow the original error. accept does not throw once it has committed.
 *   - accept returned another request's job (lost a same-key race): answer with the
 *     winner's job and collection, and remove our unused, verifiably empty one.
 *
 * collection_id always comes from the job, so it can never point at the wrong
 * collection. collection_token (T3) is in the 202 only when this request created the
 * job's collection: a replay (either branch above) answers without one, since its
 * plaintext was sent once and only its hash is stored.
 */
export const transcribe = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const principal = req.principal!;
    requireScope(principal, 'write');
    const body = (req.body ?? {}) as Record<string, unknown>;
    const title = transcribeTitle(body);
    const input = sourceInput(body);
    const idempotencyKey = req.header('Idempotency-Key') || undefined;

    if (idempotencyKey) {
      const prior = await ingestJobService.findByIdempotencyKey(principal, idempotencyKey);
      if (prior) {
        res.status(202).json(mapJob(prior, await creditsOrNone(prior)));
        return;
      }
    }

    const { collection, collectionToken } = await createCollectionRow(principal, title);
    let job;
    try {
      job = await ingestJobService.accept(principal, collection, input, idempotencyKey);
    } catch (acceptError) {
      await cleanupQuietly(collection, 'accept rejected the request');
      throw acceptError;
    }

    if (job.channelId !== collection.id) {
      // A concurrent request with the same Idempotency-Key won; its job lives elsewhere.
      await cleanupQuietly(collection, 'superseded by an idempotent replay');
      recordUsageQuietly(principal, req.ip);
      res.status(202).json(mapJob(job, await creditsOrNone(job)));
      return;
    }
    if (!principal.allChannels) {
      principal.allowedChannelIds.push(collection.id);
    }

    recordUsageQuietly(principal, req.ip);
    // accept refunds an unqueued video before it returns, so even a fresh job can carry a credit (issue #25).
    res.status(202).json({ ...mapJob(job, await creditsOrNone(job)), collection_token: collectionToken });
  } catch (error) {
    next(error);
  }
};

/** GET /v1/jobs/{jobId} (scope: read) — the owner's jobs only; anything else is 404. */
export const getJob = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const principal = req.principal!;
    requireScope(principal, 'read');
    const job = await ingestJobService.getJob(principal, req.params.jobId).catch(() => null);
    if (!job) {
      throw problems.notFound(`Job '${req.params.jobId}' does not exist.`);
    }
    res.json(mapJob(job, await ingestJobService.jobCredits(job)));
  } catch (error) {
    next(error);
  }
};

/**
 * POST /v1/collections/{collectionId}/query (scope: query) — same request, response and
 * flat fee as /v1/query (Issue #16), with no token multiplier.
 * A PUBLIC collection (TC1) answers any caller with the query scope: the caller pays the
 * public fee or uses its daily free allowance, and session_id is refused (single-turn).
 */
export const queryCollection = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const principal = req.principal!;
    const body = validateCollectionQueryBody(req.body);
    const collection = await authorizeCollectionQuery(principal, req.params.collectionId);
    refusePublicSession(collection, body.session_id);

    const result = await v1QueryService.query({
      principal,
      channel: collection,
      question: body.query,
      sessionId: body.session_id,
      route: 'collection',
      caller: { kind: principal.authMode === 'x402' ? 'payer' : 'key', ip: req.ip }
    });

    recordUsageQuietly(principal, req.ip);
    res.json(result);
  } catch (error) {
    next(error);
  }
};
