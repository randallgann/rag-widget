import Channel from '../../db/models/Channel';
import Widget from '../../db/models/Widget';
import { widgetService } from '../widget/widgetService';
import { tokenTrackingService } from '../billing/tokenTrackingService';
import { tokensToUsd, recordSpendInRedis } from '../programmaticApiKey/costGovernance';
import { config } from '../../config/environment';
import { logger } from '../../config/logger';
import { ProgrammaticPrincipal } from '../../types/programmaticApi';

export interface V1Citation {
  type: 'video';
  source_id: string;
  title?: string;
  snippet?: string;
  score?: number;
  locator: {
    start_seconds?: number;
    url?: string;
  };
}

export interface V1QueryResult {
  answer: string;
  citations: V1Citation[];
  session_id: string;
  usage: {
    input_tokens: number;
    output_tokens: number;
    cost_usd: number;
  };
}

export interface V1QueryParams {
  principal: ProgrammaticPrincipal;
  channel: Channel;
  question: string;
  sessionId?: string;
  /**
   * When true, the answer is streamed to `onChunk` as it is produced and the
   * same metering/shaping runs afterward. The returned V1QueryResult is
   * identical either way — streaming only changes delivery, not the contract.
   * Fake-chunk today (chat-copilot returns the whole answer as one chunk); the
   * shape is forward-compatible with real token streaming (ADR-0023).
   */
  streaming?: boolean;
  onChunk?: (chunk: string) => void;
}

/**
 * /v1 query orchestration. Retrieval reuses the EXISTING RAG pathway
 * (widgetService -> chat-copilot -> Qdrant); this service only handles
 * session resolution, metering, and response shaping. It never talks to
 * the vector store or the LLM directly.
 */
class V1QueryService {
  /**
   * Model id used for token-multiplier pricing of /v1 queries. The underlying
   * model is whatever chat-copilot runs; this must reference a model_pricing
   * row for correct multipliers.
   */
  private get modelId(): string {
    return process.env.V1_QUERY_MODEL_ID || config.kernelApi?.defaultModel || 'gpt-4';
  }

  async query(params: V1QueryParams): Promise<V1QueryResult> {
    const { principal, channel, question } = params;

    // Reuse the caller's session for multi-turn continuity when it is still
    // alive AND belongs to this channel; otherwise create a fresh one.
    let session = params.sessionId ? await widgetService.getCachedSession(params.sessionId) : undefined;
    if (session && session.widgetId !== `v1:${channel.id}`) {
      session = undefined;
    }
    if (!session) {
      session = await widgetService.createChannelSession(channel, principal.keyId);
    }

    // If the channel has a widget, borrow its persona (system prompt) so
    // programmatic answers match what the widget would say.
    const widget = await Widget.findOne({ where: { channelId: channel.id } });

    const result = await widgetService.executeQuery({
      widget: widget || undefined,
      channel,
      question,
      sessionId: session.id,
      streaming: params.streaming ?? false,
      onChunk: params.onChunk
    });

    const inputTokens = result.usage?.promptTokens || 0;
    const outputTokens = result.usage?.completionTokens || 0;
    const actualTokens = inputTokens + outputTokens;

    // Post-consume (capture half of authorize->capture, B5) through the
    // existing token engine with per-key attribution. An overshoot here is
    // allowed to complete — the pre-check blocks the NEXT call.
    let tokensConsumed = 0;
    if (actualTokens > 0) {
      try {
        const consumption = await tokenTrackingService.consumeTokensWithMultiplier(
          channel.userId,
          actualTokens,
          this.modelId,
          session.id,
          `v1 query on channel ${channel.id}`,
          principal.keyId
        );
        if (consumption.success) {
          tokensConsumed = consumption.tokensConsumed;
          // Reconcile the Redis pre-gate counter with the Postgres capture
          // (B5 two-phase); best-effort, the counter TTL re-seeds on a miss.
          recordSpendInRedis(principal.keyId, tokensConsumed).catch(() => undefined);
        } else {
          logger.warn(
            `v1 query completed but token capture failed for key ${principal.keyId}: ${consumption.error}`
          );
        }
      } catch (error: any) {
        logger.error(`v1 query token capture error for key ${principal.keyId}: ${error.message}`);
      }
    }

    return {
      answer: result.answer,
      citations: this.mapCitations(result.sources),
      session_id: session.id,
      usage: {
        input_tokens: inputTokens,
        output_tokens: outputTokens,
        cost_usd: tokensToUsd(tokensConsumed)
      }
    };
  }

  /**
   * Map the retrieval pathway's source shape onto the /v1 Citation contract.
   * All current sources are videos (DM1); locators are best-effort because
   * chat-copilot does not always return timestamps.
   */
  private mapCitations(
    sources: Array<{ documentId: string; title: string; relevanceScore: number; snippet?: string }> | undefined
  ): V1Citation[] {
    if (!sources || !Array.isArray(sources)) {
      return [];
    }
    return sources.map(source => ({
      type: 'video' as const,
      source_id: source.documentId,
      ...(source.title && { title: source.title }),
      ...(source.snippet && { snippet: source.snippet }),
      ...(typeof source.relevanceScore === 'number' && { score: source.relevanceScore }),
      locator: {}
    }));
  }
}

export const v1QueryService = new V1QueryService();
