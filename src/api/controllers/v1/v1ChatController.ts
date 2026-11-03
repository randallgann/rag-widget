import { Request, Response, NextFunction } from 'express';
import { authorizeChannelAccess } from '../../../services/programmaticApiKey/authorization';
import { programmaticApiKeyService } from '../../../services/programmaticApiKey/programmaticApiKeyService';
import { v1QueryService } from '../../../services/v1/v1QueryService';
import { problems, ProblemFieldError } from '../../middlewares/problemDetails';
import { logger } from '../../../config/logger';
import { isSynthesizedPrincipal } from '../../../types/programmaticApi';

const MAX_MESSAGE_LENGTH = 4000;

interface ChatBody {
  message: string;
  channel_id: string;
  session_id?: string;
  stream?: boolean;
}

function validateChatBody(body: unknown): ChatBody {
  const errors: ProblemFieldError[] = [];
  const b = (body ?? {}) as Record<string, unknown>;

  if (typeof b.channel_id !== 'string' || b.channel_id.length === 0) {
    errors.push({ field: 'channel_id', message: 'channel_id is required' });
  }
  if (typeof b.message !== 'string' || b.message.trim().length === 0) {
    errors.push({ field: 'message', message: 'message is required' });
  } else if (b.message.length > MAX_MESSAGE_LENGTH) {
    errors.push({ field: 'message', message: `message must be at most ${MAX_MESSAGE_LENGTH} characters` });
  }
  if (b.session_id !== undefined && typeof b.session_id !== 'string') {
    errors.push({ field: 'session_id', message: 'session_id must be a string' });
  }
  if (b.stream !== undefined && typeof b.stream !== 'boolean') {
    errors.push({ field: 'stream', message: 'stream must be a boolean' });
  }

  if (errors.length > 0) {
    throw problems.badRequest('Request body failed validation.', errors);
  }

  return b as unknown as ChatBody;
}

/**
 * Write one SSE `data:` line. The client parses `data:`-prefixed lines and
 * JSON-decodes the payload (ADR-0023 / gannsystems contract mock).
 */
function sseWrite(res: Response, payload: unknown): void {
  res.write(`data: ${JSON.stringify(payload)}\n\n`);
}

/**
 * POST /v1/chat (scope: query) — a channel chat turn delivered as Server-Sent
 * Events. This surface is STREAMING-ONLY (no application/json variant): the
 * response is one or more `{type:"chunk",delta}` events followed by a terminal
 * `{type:"done",session_id,usage}` event.
 *
 * Fake-chunk today: chat-copilot returns the full answer, so a turn is a single
 * chunk + done. The event shape is forward-compatible with real token streaming
 * (a producer-only change), so the client contract never has to move (ADR-0023).
 *
 * Error ordering is load-bearing. All validation, channel authorization, and the
 * B5 spend pre-gate (v1EdgeSpendPreGate middleware) resolve to RFC 9457
 * problem+json with a real status code BEFORE any SSE byte is written — that is
 * what lets the client map 400/401/402/403/404/429 to distinct states. Once the
 * 200 + text/event-stream headers are out, a mid-stream failure can only close
 * the stream cleanly; the client treats a closed stream as end-of-turn.
 *
 * A turn costs the flat query fee, like POST /v1/query (Issue #16 D3); the done
 * event reports tokens only, never a cost.
 */
export const postChat = async (req: Request, res: Response, next: NextFunction) => {
  let streamStarted = false;
  try {
    const principal = req.principal!;
    const body = validateChatBody(req.body);

    // Authorize BEFORE committing to the stream so a 403/404 is a problem+json.
    const channel = await authorizeChannelAccess(principal, body.channel_id, 'query');

    // Commit to streaming. Past this line, failures close the stream — they can
    // no longer be surfaced as a problem+json (headers are already sent).
    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no'); // Best-effort unbuffering hint.
    streamStarted = true;

    const result = await v1QueryService.query({
      principal,
      channel,
      question: body.message,
      sessionId: body.session_id,
      streaming: true,
      onChunk: (chunk: string) => {
        sseWrite(res, { type: 'chunk', delta: chunk });
      }
    });

    sseWrite(res, {
      type: 'done',
      session_id: result.session_id,
      usage: {
        input_tokens: result.usage.input_tokens,
        output_tokens: result.usage.output_tokens
      }
    });
    res.end();

    // Fire-and-forget: bump last_used_at + audit trail. A synthesized principal (x402 payer,
    // collection token, web session) has no key row to stamp (R1, F13).
    if (!isSynthesizedPrincipal(principal)) {
      programmaticApiKeyService.recordUsage(principal.keyId, req.ip).catch(err => {
        logger.warn(`Failed to record key usage: ${err.message}`);
      });
    }
  } catch (error) {
    if (streamStarted) {
      // Mid-stream failure: close cleanly. A problem+json is impossible once the
      // SSE headers are out; rethrowing would leave the client hanging.
      logger.error(`/v1/chat stream failed after headers: ${(error as Error).message}`);
      res.end();
      return;
    }
    next(error);
  }
};
