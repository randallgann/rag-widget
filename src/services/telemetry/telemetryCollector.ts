/**
 * Client-side telemetry collector for chat interactions.
 * Captures timing metrics and sends them to the backend.
 *
 * This service is designed to be fire-and-forget - it won't block
 * the chat flow if telemetry fails to send.
 */

import { TelemetryTimestamps, TelemetryIngestPayload } from '../../types/telemetry';
import { createLogger } from '../../utils/logger';

const logger = createLogger('TELEMETRY');

interface TelemetryCollectorOptions {
  authenticatedFetch: (url: string, options?: RequestInit) => Promise<Response>;
  logger?: {
    debug: (message: string, data?: unknown) => void;
    error: (message: string, data?: unknown) => void;
  };
}

interface PendingTelemetry {
  messageId: string;
  channelId?: string;
  widgetId?: string;
  modelName: string;
  timestamps: TelemetryTimestamps;
}

/**
 * TelemetryCollector captures timing metrics during chat interactions
 * and sends them to the backend for persistence and analysis.
 */
export class TelemetryCollector {
  private authenticatedFetch: (url: string, options?: RequestInit) => Promise<Response>;
  private logger: {
    debug: (message: string, data?: unknown) => void;
    error: (message: string, data?: unknown) => void;
  };
  private pendingTelemetry: Map<string, PendingTelemetry> = new Map();

  constructor(options: TelemetryCollectorOptions) {
    this.authenticatedFetch = options.authenticatedFetch;
    this.logger = options.logger || {
      debug: (message: string, data?: unknown) => logger.debug(message, data),
      error: (message: string, data?: unknown) => logger.error(message, data)
    };
  }

  /**
   * Start tracking a new message interaction.
   * Call this when the user clicks "Send".
   * @param messageId - Unique message ID
   * @param channelIdOrWidgetId - Channel ID or Widget ID (depending on context)
   * @param modelName - Name of the model being used
   * @param isWidget - If true, the ID is a widget ID; if false, it's a channel ID
   */
  startTracking(messageId: string, channelIdOrWidgetId: string, modelName: string, isWidget: boolean = false): void {
    this.logger.debug('Starting telemetry tracking', { messageId, channelIdOrWidgetId, modelName, isWidget });

    this.pendingTelemetry.set(messageId, {
      messageId,
      channelId: isWidget ? undefined : channelIdOrWidgetId,
      widgetId: isWidget ? channelIdOrWidgetId : undefined,
      modelName,
      timestamps: {
        sendTimestamp: performance.now()
      }
    });
  }

  /**
   * Transfer tracking from a temporary ID to the actual message ID.
   * Call this when the actual message ID becomes available.
   */
  transferTracking(fromId: string, toId: string): void {
    const pending = this.pendingTelemetry.get(fromId);
    if (pending) {
      this.logger.debug('Transferring telemetry tracking', { fromId, toId });
      pending.messageId = toId;
      this.pendingTelemetry.delete(fromId);
      this.pendingTelemetry.set(toId, pending);
    } else {
      this.logger.debug('No pending telemetry to transfer', { fromId, toId });
    }
  }

  /**
   * Record when the first response chunk is received.
   * Call this when SignalR receives the first chunk.
   */
  recordFirstChunk(messageId: string): void {
    const pending = this.pendingTelemetry.get(messageId);
    if (pending && !pending.timestamps.firstChunkTimestamp) {
      pending.timestamps.firstChunkTimestamp = performance.now();
      this.logger.debug('Recorded first chunk timestamp', {
        messageId,
        ttftMs: pending.timestamps.firstChunkTimestamp - pending.timestamps.sendTimestamp
      });
    }
  }

  /**
   * Complete tracking and send telemetry to the backend.
   * Call this when the response is fully received.
   *
   * @returns The final RTT in milliseconds, or null if tracking wasn't started
   */
  async completeTracking(
    messageId: string,
    options: {
      isError?: boolean;
      isPartial?: boolean;
      errorMessage?: string;
      region?: string;
    } = {}
  ): Promise<number | null> {
    this.logger.debug('completeTracking called', {
      messageId,
      options,
      pendingKeys: Array.from(this.pendingTelemetry.keys())
    });

    const pending = this.pendingTelemetry.get(messageId);
    if (!pending) {
      this.logger.debug('No pending telemetry for message', { messageId, availableKeys: Array.from(this.pendingTelemetry.keys()) });
      return null;
    }

    this.logger.debug('Found pending telemetry', {
      messageId,
      channelId: pending.channelId,
      widgetId: pending.widgetId,
      modelName: pending.modelName
    });

    const completeTimestamp = performance.now();
    const rttMs = Math.round(completeTimestamp - pending.timestamps.sendTimestamp);
    const ttftMs = pending.timestamps.firstChunkTimestamp
      ? Math.round(pending.timestamps.firstChunkTimestamp - pending.timestamps.sendTimestamp)
      : undefined;

    this.logger.debug('Completing telemetry tracking', {
      messageId,
      rttMs,
      ttftMs,
      isError: options.isError,
      isPartial: options.isPartial
    });

    // Build the payload
    const payload: TelemetryIngestPayload = {
      messageId: pending.messageId,
      channelId: pending.channelId,
      widgetId: pending.widgetId,
      rttMs,
      ttftMs,
      modelName: pending.modelName,
      region: options.region,
      isError: options.isError || false,
      isPartial: options.isPartial || false,
      errorMessage: options.errorMessage
    };

    // Clean up pending entry
    this.pendingTelemetry.delete(messageId);

    // Fire-and-forget: send telemetry without blocking
    this.sendTelemetry(payload).catch(error => {
      this.logger.error('Failed to send telemetry', error);
    });

    return rttMs;
  }

  /**
   * Cancel tracking for a message (e.g., if user cancels or navigates away).
   */
  cancelTracking(messageId: string): void {
    if (this.pendingTelemetry.has(messageId)) {
      this.logger.debug('Cancelling telemetry tracking', { messageId });
      this.pendingTelemetry.delete(messageId);
    }
  }

  /**
   * Get the current elapsed time for a message being tracked.
   * Useful for displaying a live timer.
   */
  getElapsedTime(messageId: string): number | null {
    const pending = this.pendingTelemetry.get(messageId);
    if (!pending) {
      return null;
    }
    return performance.now() - pending.timestamps.sendTimestamp;
  }

  /**
   * Check if a message is currently being tracked.
   */
  isTracking(messageId: string): boolean {
    return this.pendingTelemetry.has(messageId);
  }

  /**
   * Send telemetry to the backend.
   * This is fire-and-forget - errors are logged but don't propagate.
   */
  private async sendTelemetry(payload: TelemetryIngestPayload): Promise<void> {
    this.logger.debug('Attempting to send telemetry', {
      messageId: payload.messageId,
      channelId: payload.channelId,
      widgetId: payload.widgetId,
      rttMs: payload.rttMs,
      ttftMs: payload.ttftMs,
      modelName: payload.modelName
    });

    try {
      this.logger.debug('Calling authenticatedFetch for telemetry POST');
      const response = await this.authenticatedFetch('/api/telemetry', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload)
      });

      this.logger.debug('Telemetry POST response received', { status: response.status, ok: response.ok });

      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        this.logger.error('Telemetry API returned error', {
          status: response.status,
          error: errorData
        });
        return;
      }

      const responseData = await response.json().catch(() => ({}));
      this.logger.debug('Telemetry sent successfully', { messageId: payload.messageId, response: responseData });
    } catch (error) {
      this.logger.error('Failed to send telemetry to API', { error, payload });
    }
  }
}

/**
 * Create a singleton-like telemetry collector for a component.
 * Use this in a useRef or useMemo to avoid recreating on every render.
 */
export function createTelemetryCollector(options: TelemetryCollectorOptions): TelemetryCollector {
  return new TelemetryCollector(options);
}
