/**
 * Which paid attempt a failure report belongs to (Issue #34 R22). A paid upload, widget-content
 * source or dashboard video can be processed several times; each attempt starts when its debit
 * and claim commit (processing_started_at, or the video's ingest job's created_at). A failure
 * message is acted on only when it is FINAL, the row is still in flight, and the message is not
 * older than the attempt in flight; only then is that attempt refunded. A failure without a
 * timestamp still fails an in-flight row, but is never refunded automatically: it is logged as
 * refund_unattributed for a person to reconcile.
 *
 * Every status write is pinned to the attempt it read (attemptWhere): Postgres re-checks the status
 * AND the attempt start at write time, so a report read for attempt A can never land on an attempt B
 * claimed in between, and a progress or retry report can never reopen a finished row.
 */
import { Op, WhereOptions } from 'sequelize';

/** The in-flight statuses a final failure may end (never completed or already failed). */
export const IN_FLIGHT_STATUSES = ['pending', 'processing'] as const;

export function isInFlight(status: string | null | undefined): boolean {
  return (IN_FLIGHT_STATUSES as readonly string[]).includes(status ?? '');
}

/** A success may also land on a failed row of the same attempt (a late success after a failure). */
export const COMPLETABLE_STATUSES = ['pending', 'processing', 'failed'] as const;

/**
 * The WHERE of a status write for the attempt that was read: this row, still in one of `statuses`,
 * and still the same attempt (its processing_started_at unchanged; rows that never recorded a start
 * are pinned on status alone).
 */
export function attemptWhere(id: string, attemptStartedAt: Date | null | undefined, statuses: readonly string[]): WhereOptions {
  return {
    id,
    processingStatus: { [Op.in]: [...statuses] },
    ...(attemptStartedAt ? { processingStartedAt: attemptStartedAt } : {}),
  };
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
