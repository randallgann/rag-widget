/**
 * Telemetry types for tracking chat interaction latency metrics.
 */

/**
 * A single telemetry record for a chat message interaction.
 * Captures timing metrics, context, and status for analysis.
 */
export interface TelemetryRecord {
  messageId: string;
  channelId?: string;  // Optional for widget-centric telemetry
  widgetId?: string;   // Optional for channel-based telemetry
  userId?: string;

  // Timing metrics (milliseconds)
  rttMs: number;
  ttftMs?: number;

  // Context
  modelName: string;
  region?: string;

  // Status flags
  isError: boolean;
  isPartial: boolean;
  errorMessage?: string;

  createdAt: Date;
}

/**
 * Timestamps captured during the message lifecycle.
 * Used by the client to calculate RTT and TTFT.
 */
export interface TelemetryTimestamps {
  /** performance.now() when Send button clicked */
  sendTimestamp: number;
  /** performance.now() when first response chunk received */
  firstChunkTimestamp?: number;
  /** performance.now() when response is complete */
  completeTimestamp?: number;
}

/**
 * Aggregated metrics for dashboard display.
 */
export interface TelemetryMetrics {
  totalMessages: number;
  avgRttMs: number;
  avgTtftMs: number;
  p50RttMs: number;
  p95RttMs: number;
  p99RttMs: number;
  errorRate: number;
}

/**
 * Query parameters for fetching telemetry data.
 */
export interface TelemetryQuery {
  channelId?: string;
  widgetId?: string;
  modelName?: string;
  region?: string;
  startDate: Date;
  endDate: Date;
  granularity: 'minute' | 'hour' | 'day';
}

/**
 * Time series data point for charts.
 */
export interface TelemetryTimeSeriesPoint {
  timestamp: string;
  avgRttMs: number;
  avgTtftMs?: number;
  count: number;
}

/**
 * Per-model breakdown for comparison charts.
 */
export interface TelemetryByModel {
  modelName: string;
  avgRttMs: number;
  avgTtftMs?: number;
  p50RttMs: number;
  p95RttMs: number;
  p99RttMs: number;
  count: number;
}

/**
 * Per-region breakdown for geographic analysis.
 */
export interface TelemetryByRegion {
  region: string;
  avgRttMs: number;
  avgTtftMs?: number;
  count: number;
}

/**
 * Full response structure for telemetry metrics API.
 */
export interface TelemetryMetricsResponse {
  summary: TelemetryMetrics;
  timeSeries: TelemetryTimeSeriesPoint[];
  byModel: TelemetryByModel[];
  byRegion?: TelemetryByRegion[];
}

/**
 * Payload sent to the telemetry ingestion endpoint.
 */
export interface TelemetryIngestPayload {
  messageId: string;
  channelId?: string;  // Optional for widget-centric telemetry
  widgetId?: string;   // Optional for channel-based telemetry
  rttMs: number;
  ttftMs?: number;
  modelName: string;
  region?: string;
  isError: boolean;
  isPartial: boolean;
  errorMessage?: string;
}
