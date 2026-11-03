import { logger } from '../../config/logger';
import type { CollectionQueryCallerKind, CollectionQueryOutcome, CollectionQuerySource } from '../../db/models/CollectionQueryEvent';
import { ipHash } from './publicAllowance';

/** One public-collection query outcome (TC1 §8.3). */
export interface PublicQueryEvent {
  collectionId: string;
  callerKind: CollectionQueryCallerKind;
  userId?: string | null;
  apiKeyId?: string | null;
  payerAddress?: string | null;
  /** The raw client IP; only its sha256 hex is stored. */
  ip?: string | null;
  outcome: CollectionQueryOutcome;
  feeUsdMicros?: number;
  x402PaymentId?: string | null;
  /** 'web' for the public search page (#51); absent = 'v1', the database default. */
  source?: CollectionQuerySource;
}

/** The columns every writer sets. `source` is added only for a web row (migration 022). */
const BASE_FIELDS = ['collectionId', 'callerKind', 'userId', 'apiKeyId', 'payerAddress', 'ipHash', 'outcome', 'feeUsdMicros', 'x402PaymentId'] as const;

/**
 * Write one collection_query_events row. Measurement must never cost an answer: a failure
 * is logged and swallowed. The model is imported lazily so suites that mock config/db load
 * nothing new. A /v1 row never names `source` (the default 'v1' applies), so the /v1 writers do
 * not depend on migration 022; a web row names it.
 */
export async function recordPublicQueryEvent(event: PublicQueryEvent): Promise<void> {
  try {
    const { default: CollectionQueryEvent } = await import('../../db/models/CollectionQueryEvent');
    await CollectionQueryEvent.create({
      collectionId: event.collectionId,
      callerKind: event.callerKind,
      userId: event.userId || null,
      apiKeyId: event.apiKeyId || null,
      payerAddress: event.payerAddress || null,
      ipHash: event.ip ? ipHash(event.ip) : null,
      outcome: event.outcome,
      feeUsdMicros: event.feeUsdMicros ?? 0,
      x402PaymentId: event.x402PaymentId || null,
      ...(event.source === 'web' && { source: 'web' as const }),
    }, { fields: event.source === 'web' ? [...BASE_FIELDS, 'source'] : [...BASE_FIELDS] });
  } catch (error: unknown) {
    logger.warn(`v1 public query event for collection ${event.collectionId} not recorded (${event.outcome}): `
      + `${error instanceof Error ? error.message : error}`);
  }
}
