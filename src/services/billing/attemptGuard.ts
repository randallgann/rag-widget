/**
 * Which paid attempt a failure report belongs to (Issue #34 R22). A paid upload, widget-content
 * source or dashboard video can be processed several times; each attempt starts when its debit
 * and claim commit (processing_started_at, or the video's ingest job's created_at). A failure
 * message is acted on only when it is FINAL, the row is still in flight, and the message is not
 * older than the attempt in flight; only then is that attempt refunded. A failure without a
 * timestamp still fails an in-flight row, but is never refunded automatically: it is logged as
 * refund_unattributed for a person to reconcile.
 */

/** The in-flight statuses a final failure may end (never completed or already failed). */
export const IN_FLIGHT_STATUSES = ['pending', 'processing'] as const;

export function isInFlight(status: string | null | undefined): boolean {
  return (IN_FLIGHT_STATUSES as readonly string[]).includes(status ?? '');
}

/** The message's own time, or null when it has none (or an unreadable one). */
export function messageTime(timestamp: unknown): Date | null {
  if (typeof timestamp !== 'string' || timestamp.trim() === '') return null;
  const time = new Date(timestamp);
  return Number.isNaN(time.getTime()) ? null : time;
}

/** True when the message predates the attempt now in flight: it belongs to an earlier attempt. */
export function isFromEarlierAttempt(timestamp: unknown, attemptStartedAt: Date | null | undefined): boolean {
  const time = messageTime(timestamp);
  return Boolean(time && attemptStartedAt && time.getTime() < new Date(attemptStartedAt).getTime());
}
