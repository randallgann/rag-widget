import { Request, Response, NextFunction } from 'express';
import { authorizeChannelAccess } from '../../../services/programmaticApiKey/authorization';
import { programmaticApiKeyService } from '../../../services/programmaticApiKey/programmaticApiKeyService';
import { v1QueryService } from '../../../services/v1/v1QueryService';
import { problems, ProblemFieldError } from '../../middlewares/problemDetails';
import { SOURCE_TYPES } from './mappers';
import { logger } from '../../../config/logger';
import { isSynthesizedPrincipal } from '../../../types/programmaticApi';

const MAX_QUERY_LENGTH = 4000;

interface QueryBody {
  channel_id: string;
  query: string;
  session_id?: string;
  top_k?: number;
  source_types?: string[];
}

function validateQueryBody(body: unknown): QueryBody {
  const errors: ProblemFieldError[] = [];
  const b = (body ?? {}) as Record<string, unknown>;

  if (typeof b.channel_id !== 'string' || b.channel_id.length === 0) {
    errors.push({ field: 'channel_id', message: 'channel_id is required' });
  }
  if (typeof b.query !== 'string' || b.query.trim().length === 0) {
    errors.push({ field: 'query', message: 'query is required' });
  } else if (b.query.length > MAX_QUERY_LENGTH) {
    errors.push({ field: 'query', message: `query must be at most ${MAX_QUERY_LENGTH} characters` });
  }
  if (b.session_id !== undefined && typeof b.session_id !== 'string') {
    errors.push({ field: 'session_id', message: 'session_id must be a string' });
  }
  if (b.top_k !== undefined && (!Number.isInteger(b.top_k) || (b.top_k as number) < 1 || (b.top_k as number) > 20)) {
    errors.push({ field: 'top_k', message: 'top_k must be an integer between 1 and 20' });
  }
  if (b.source_types !== undefined) {
    if (!Array.isArray(b.source_types) ||
        b.source_types.some(t => !(SOURCE_TYPES as readonly string[]).includes(t as string))) {
      errors.push({ field: 'source_types', message: `source_types must be an array of: ${SOURCE_TYPES.join(', ')}` });
    }
  }

  if (errors.length > 0) {
    throw problems.badRequest('Request body failed validation.', errors);
  }

  return b as unknown as QueryBody;
}

/**
 * POST /v1/query (scope: query) — retrieval-augmented query against a
 * channel's indexed knowledge with two-phase cost governance (B5). The
 * authorize half (402 on exhaustion) runs in the v1SpendPreGate middleware
 * BEFORE this controller; the capture half is the flat query fee (Issue #16),
 * debited from the channel owner inside v1QueryService, which then reconciles
 * the Redis counter.
 */
export const postQuery = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const principal = req.principal!;
    const body = validateQueryBody(req.body);

    const channel = await authorizeChannelAccess(principal, body.channel_id, 'query');

    const result = await v1QueryService.query({
      principal,
      channel,
      question: body.query,
      sessionId: body.session_id
    });

    // Fire-and-forget: bump last_used_at + audit trail. A synthesized principal (x402 payer,
    // collection token, web session) has no key row to stamp (R1, F13).
    if (!isSynthesizedPrincipal(principal)) {
      programmaticApiKeyService.recordUsage(principal.keyId, req.ip).catch(err => {
        logger.warn(`Failed to record key usage: ${err.message}`);
      });
    }

    res.json(result);
  } catch (error) {
    next(error);
  }
};
