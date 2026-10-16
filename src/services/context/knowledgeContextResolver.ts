/**
 * Knowledge Context Resolver — the SINGLE owner of context resolution (D-03).
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * THIS FILE IS THE ONLY PLACE IN `src/` ALLOWED TO CONTAIN THE `cc-${` TEMPLATE.
 * A guardrail test (tests/unit/services/context/nameGuardrail.test.ts, KC-05)
 * fails the build if a second one appears anywhere else. Build collection names
 * with collectionName() / collectionNamePrefix() / collectionNameForWidget().
 * ─────────────────────────────────────────────────────────────────────────────
 *
 * READ/DELETE SITES MUST CALL `collectionNameForWidget(widget, type)`.
 * Do NOT call `collectionName(await resolveForWidget(w), 'default')` instead —
 * it skips the stored-column check, which is the ADOPTED-DEMO SHIELD:
 * `adoptDemoContent` (src/services/demo/demoWidgetService.ts) re-keys
 * `Widget.userId` and `ContentSource.userId` to the adopting user but
 * deliberately NEVER touches `qdrantCollectionName`. So an adopted demo widget
 * permanently has `widget.userId != the userId embedded in its collection name`
 * (which stays DEMO_ACCOUNT_ID). Recomputing the name would query an EMPTY
 * collection and silently lose the user's content — a D-07 violation.
 * (AMENDMENT 1 / KC1_USERID_DECISION.md §6 rider 1.)
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * THE CHANNEL SIDE IS STORED-FIRST (D-05 / KC-09).
 * `resolveForChannel` reads `channel.contextId` BEFORE recomputing from
 * (folder.slug || channel.id). Two rules follow, and both are load-bearing:
 *
 *   1. STORED ALWAYS WINS on disagreement. A drift means a human renamed a folder
 *      under a live collection — the vectors are still physically in the collection
 *      the STORED name points at, so the stored value is the only correct answer.
 *      The resolver logs `context-drift` and returns stored. It never "repairs" the
 *      row at runtime (that would be a D-07 data-movement decision, i.e. a human's).
 *
 *   2. A CHANNEL INSTANCE LOADED WITHOUT THE IDENTITY COLUMNS IS NEVER PERSISTED
 *      BACK TO. Sequelize leaves an attribute `undefined` when the column was not
 *      SELECTed, so `!channel.contextId` cannot distinguish "no stored identity"
 *      (safe to fill) from "identity not loaded by THIS query" (unknowable). The
 *      lazy persist-back is therefore gated on hasLoadedAttribute() — attribute
 *      PRESENCE, not truthiness. See that helper for the full failure mode.
 *
 * A caller-driven invariant sweep / drift repair tool is a KC-3 (Phase 24) concern —
 * this module deliberately exports no drift function (an exported checker with no
 * caller detects nothing).
 * ─────────────────────────────────────────────────────────────────────────────
 *
 * PRECEDENCE IS SCOPED BY WIDGET KIND, and the scoping is deliberate:
 *   - standalone widget (channelId null) -> the STORED name wins (the shield above).
 *   - channel-bound widget              -> the CHANNEL's computed name wins. A stored
 *     widget-slug name on a channel-bound widget IS the F-05 bug — no data ever lived
 *     under it, because ingest has always written channel-bound content into the
 *     channel's collection. Honoring it would re-introduce F-02 through the fix itself.
 *
 * 🔴 …AND UNDER THE KC-3 FK, THE PARTITION KEY IS STILL `widget.channelId` — **NEVER**
 * `ref.origin`. `origin` is a property of the SHARED context ROW; channel-boundness is a
 * property of the WIDGET. They are not the same partition, because ONE ROW CAN BE SHARED BY
 * ENTITIES OF DIFFERENT KINDS: a STANDALONE widget whose slug collides with one of the same
 * user's channel `context_id`s attaches to that channel's `origin='channel'` row (migration
 * 014 backfills exactly this — it is not hypothetical).
 *
 *   IF THIS EVER KEYS ON `origin`, A STANDALONE WIDGET SHARING A CHANNEL'S ROW LOSES ITS
 *   STORED NAME AND ITS CONTENT IS ORPHANED.
 *
 * KC-18 demotes `channelId` from CONTEXT RESOLUTION (which contextId you get — that is the
 * FK's job now). It does NOT demote it from NAME AUTHORITY (which source wins: computed vs
 * stored). Different questions; the shield depends on the second one staying widget-keyed.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * THE PERSIST-FORWARD GATE IS PER-COLUMN AND PER-DERIVATION (KC-17). See
 * persistContextForward(): Gate A writes only columns that were actually SELECTed; Gate B
 * refuses to write ANYTHING derived from a column that was not read. A gate on ONE column
 * does not protect the OTHER — a Channel loaded WITH `knowledgeContextId` but WITHOUT
 * `contextId` must write nothing at all, not even the FK.
 * ─────────────────────────────────────────────────────────────────────────────
 *
 * CROSS-SERVICE CONTRACT: the unit that crosses the wire is the (userId, contextId)
 * PAIR, never the collection name. chat-copilot rebuilds the name independently via
 * QdrantCollectionName.ToString() (webapi/Models/Storage/QdrantCollectionName.cs), so
 * collectionName() output MUST stay byte-identical to it (INV-KC) — that is what
 * normalizeId() mirrors. Wire payloads (ChatCopilotImportRequest.channelId, the kernel
 * `contextId`) always carry the RAW `ref.contextId` — never a normalized or prefixed value.
 */

import { Transaction } from 'sequelize';
import Channel from '../../db/models/Channel';
import Folder from '../../db/models/Folder';
import Widget from '../../db/models/Widget';
import KnowledgeContext from '../../db/models/KnowledgeContext';
import { logger } from '../../config/logger';

/** The two Qdrant collection flavours chat-copilot maintains per context. */
export type CollectionType = 'default' | 'memory';

/**
 * How a context was derived. Provenance only — for logging and drift detection.
 * NEVER branch routing logic on this outside of this module.
 */
export type ContextSource =
  | 'fk'
  | 'stored'
  | 'folder-slug'
  | 'channel-id'
  | 'widget-slug'
  | 'widget-id'
  | 'channel-of-widget'
  | 'document-default';

/**
 * How a knowledge_contexts ROW came to exist.
 *
 * 🔴 PROVENANCE ONLY. Surfaced for callers, logs and the KC-19 checker. It is **NOT** a
 * routing or precedence input — do NOT branch name-authority on it. `origin` belongs to the
 * shared context ROW, and two entities of DIFFERENT KINDS can share one row (a standalone
 * widget whose slug collides with a channel's context_id sits on that channel's
 * `origin='channel'` row). Keying authority on it orphans that widget's vectors.
 */
export type ContextOrigin = 'channel' | 'widget' | 'demo' | 'document' | 'collection';

/** The resolved knowledge context. `(userId, contextId)` is the cross-service unit. */
export interface KnowledgeContextRef {
  userId: string;
  contextId: string;
  source: ContextSource;
  /** Populated ONLY when `source === 'fk'`. Provenance — never a routing input. */
  origin?: ContextOrigin;
}

/** The identity of a registry row to create-or-attach. */
export interface EnsureContextParams {
  userId: string;
  contextId: string;
  origin: ContextOrigin;
  displayName?: string | null;
}

const DEFAULT_SUFFIX = '-default';

/**
 * Mirror of chat-copilot's `QdrantCollectionName.NormalizeId`: every character that
 * is not `[a-zA-Z0-9]` becomes a single `-` (per character — no collapsing, no trimming).
 *
 * For every id shape that exists today (UUIDs, `[a-z0-9-]` slugs, the literal
 * 'default') this is the IDENTITY function, so no existing collection is renamed (D-07).
 * It exists to close the latent divergence for any future id containing another char.
 */
export function normalizeId(id: string): string {
  let out = '';
  for (const c of id) {
    out += /[a-zA-Z0-9]/.test(c) ? c : '-';
  }
  return out;
}

/** Normalize one segment, warning when it actually changes (never fires on today's data). */
function normalizeSegment(raw: string): string {
  const normalized = normalizeId(raw);
  if (normalized !== raw) {
    logger.warn('[knowledge-context] id normalized for collection name', { raw, normalized });
  }
  return normalized;
}

/** `cc-{userId}-{contextId}-{type}` — byte-identical to QdrantCollectionName.ToString(). */
export function collectionName(ref: KnowledgeContextRef, type: CollectionType): string {
  return `cc-${normalizeSegment(ref.userId)}-${normalizeSegment(ref.contextId)}-${normalizeSegment(type)}`;
}

/** `cc-{userId}-{contextId}` — the name without its trailing type segment. */
export function collectionNamePrefix(ref: KnowledgeContextRef): string {
  return `cc-${normalizeSegment(ref.userId)}-${normalizeSegment(ref.contextId)}`;
}

/**
 * 🔴 THE MOST IMPORTANT PREDICATE IN THIS MODULE.
 *
 * "Was this column actually SELECTed?" — NOT "does it have a value?".
 *
 * Sequelize omits a key from `dataValues` ENTIRELY when the column was not in the
 * query's `attributes` list, so the instance reports `undefined` for it. That makes
 * `!channel.contextId` TRUE for two utterly different states:
 *
 *   (a) the row genuinely has NULL in `context_id`   -> safe to compute and fill;
 *   (b) the row's `context_id` was simply NOT LOADED -> we have NO IDEA what is stored.
 *
 * Conflating them is how a bug-fix destroys data: rename folder `claude` -> `claude-2`
 * while the vectors physically live in `cc-{u}-claude-default`. A read through a
 * PROJECTED query (e.g. `attributes: ['id','userId','folderId']`) sees `undefined`,
 * recomputes `claude-2`, and — if the persist-back is not gated — WRITES it, erasing
 * the only record of where the vectors actually are. Every later chat then silently
 * retrieves from an empty collection.
 *
 * hasOwnProperty is the only thing that separates (a) from (b). The persist-back is
 * gated on it: case (b) computes, returns, and writes NOTHING.
 *
 * KC-3 generalizes this to any Model (Channel OR Widget) and any column, because there are
 * now TWO persisted identity columns and A GATE ON ONE DOES NOT PROTECT THE OTHER.
 */
function hasLoadedAttribute(instance: unknown, key: string): boolean {
  const bag = (instance as { dataValues?: Record<string, unknown> } | null)?.dataValues;
  return Object.prototype.hasOwnProperty.call(bag ?? {}, key);
}

/**
 * KC-16/KC-17 — create-or-attach the registry row for a `(userId, contextId)` pair.
 *
 * 🔴 INSERT … ON CONFLICT DO NOTHING, THEN LINK BY LOOKUP. Never `findOrCreate`: inside a
 * Postgres transaction a UNIQUE violation ABORTS THE WHOLE TRANSACTION, which is exactly the
 * failure this must not have (T-24-11). `bulkCreate({ ignoreDuplicates: true })` compiles to
 * ON CONFLICT DO NOTHING, and the follow-up lookup finds the row whether this call created it
 * or a concurrent one did.
 *
 * When the pair ALREADY EXISTS WITH A DIFFERENT `origin` — a standalone widget whose slug
 * collides with one of the same user's channel context_ids — the EXISTING row wins and is
 * SHARED. That is correct by definition: the same `(userId, contextId)` pair names the same
 * Qdrant collection, so it is the same namespace and there can only be one row for it.
 * 🔴 THIS IS EXACTLY WHY `origin` CANNOT BE A PRECEDENCE INPUT (see collectionNameForWidget).
 */
export async function ensureKnowledgeContext(
  params: EnsureContextParams,
  transaction?: Transaction,
): Promise<KnowledgeContext> {
  const { userId, contextId, origin, displayName } = params;

  await KnowledgeContext.bulkCreate(
    [{ userId, contextId, origin, displayName: displayName ?? null }],
    { ignoreDuplicates: true, transaction },
  );

  const row = await KnowledgeContext.findOne({ where: { userId, contextId }, transaction });
  if (!row) {
    // Not a fallback case: the row was just inserted-or-already-there. Its absence means it
    // vanished between the two statements — a real error, and one we must not paper over by
    // leaving an entity FK-less and silently unregistered.
    throw new Error(
      `Failed to ensure knowledge context for (${userId}, ${contextId}) — row not found after upsert`,
    );
  }
  return row;
}

/** The instance shape persistContextForward needs. Both Channel and Widget satisfy it. */
type PersistableInstance = {
  id: string;
  isNewRecord?: boolean;
  update: (values: Record<string, unknown>) => Promise<unknown>;
};

/**
 * 🔴 PERSIST-FORWARD — THE GATE IS PER-COLUMN AND PER-DERIVATION, NOT PER-INSTANCE.
 *
 * A gate on the INSTANCE ("is knowledgeContextId loaded?") does not protect the OTHER columns
 * in the payload. A Channel projected WITH `knowledgeContextId` and WITHOUT `contextId` would
 * pass such a gate, recompute from `folders`, and overwrite `contextId` +
 * `qdrant_collection_name` — the folder-rename clobber KC-2 exists to prevent, walking back in
 * through the new column. So there are TWO gates and BOTH must hold:
 *
 *   Gate A — PAYLOAD GATE: never write a column you did not read.
 *   Gate B — DERIVATION GATE: never write a value DERIVED from a column you did not read.
 *            (An FK written from data we never read encodes a decision made behind the stored
 *            column's back — so if any declared input is unloaded we write NOTHING AT ALL,
 *            not even the keys that passed Gate A.)
 *
 * The branch table the callers use:
 *
 *   | Branch                        | payload                                            | derivedFrom              |
 *   |-------------------------------|----------------------------------------------------|--------------------------|
 *   | channel, stored-hit + FK null | {knowledgeContextId}                               | ['contextId']            |
 *   | channel, compute              | {contextId, qdrantCollectionName, knowledgeContextId} | ['contextId','folderId'] |
 *   | widget, legacy heal via channel | {knowledgeContextId}                             | ['channelId']            |
 *   | widget, standalone compute    | {knowledgeContextId}                               | ['channelId','slug']     |
 *
 * Note the widget rows: a widget projected WITHOUT `slug` computes `contextId = widget.id` and
 * would point its FK at the WRONG row. A channel projected WITHOUT `folderId` falls to
 * `contextId = channel.id` and would do the same. Gate B is what prevents both.
 */
async function persistContextForward(
  instance: PersistableInstance,
  payload: Record<string, unknown>,
  derivedFrom: string[],
  ensure: EnsureContextParams | null,
  logCtx: { entity: 'channel' | 'widget'; id: string; source: ContextSource },
): Promise<void> {
  const idKey = logCtx.entity === 'channel' ? 'channelId' : 'widgetId';

  // (1) Nothing to UPDATE yet.
  if (instance.isNewRecord) {
    return;
  }

  // (2) 🔴 GATE B — derivation gate.
  const unloadedInputs = derivedFrom.filter((k) => !hasLoadedAttribute(instance, k));
  if (unloadedInputs.length > 0) {
    // Message preserved verbatim from KC-2 (a pinned regression assertion depends on it):
    // this IS "loaded without identity columns", now stated per-derivation.
    logger.warn(
      `[knowledge-context] ${logCtx.entity} loaded without identity columns; skipping persist-back`,
      { [idKey]: logCtx.id, missingDerivationInputs: unloadedInputs },
    );
    return;
  }

  // (3) 🔴 GATE A — payload gate.
  const writable: Record<string, unknown> = {};
  const dropped: string[] = [];
  for (const key of Object.keys(payload)) {
    if (hasLoadedAttribute(instance, key)) {
      writable[key] = payload[key];
    } else {
      dropped.push(key);
    }
  }
  if (dropped.length > 0) {
    logger.warn('[knowledge-context] dropping unloaded columns from persist payload', {
      [idKey]: logCtx.id,
      dropped,
    });
  }
  if (Object.keys(writable).length === 0) {
    return;
  }

  // (4) Only NOW mint the registry row — and only if we are actually going to write the FK.
  //     (Never create registry rows from a read that cannot store the link.)
  if (Object.prototype.hasOwnProperty.call(writable, 'knowledgeContextId')) {
    if (!ensure) {
      delete writable.knowledgeContextId;
    } else {
      try {
        const kc = await ensureKnowledgeContext(ensure);
        writable.knowledgeContextId = kc.id;
      } catch (error) {
        // A read must never fail because a registry fill failed. Drop the FK and let the
        // other columns (if any) still heal.
        logger.warn('[knowledge-context] failed to ensure registry row', {
          [idKey]: logCtx.id,
          error,
        });
        delete writable.knowledgeContextId;
      }
    }
    if (Object.keys(writable).length === 0) {
      return;
    }
  }

  // (5) Write. A read must never fail because a cache fill failed.
  try {
    await instance.update(writable);
  } catch (error) {
    logger.warn(`[knowledge-context] failed to persist ${logCtx.entity} identity`, {
      [idKey]: logCtx.id,
      error,
    });
    return;
  }

  // (6) KC-17 requires each fallback to be observable in prod.
  logger.info('[knowledge-context] persisted context forward', {
    entity: logCtx.entity,
    [idKey]: logCtx.id,
    source: logCtx.source,
    wrote: Object.keys(writable),
  });
}

/**
 * D-04 channel rule (the COMPUTE path): a foldered channel resolves to its folder slug;
 * a folderless channel (or one whose folder row is missing / has a null-or-empty slug)
 * falls back to the raw channel id — the legacy branch F-03 requires.
 *
 * Exported (KC-17) so the CREATION paths can resolve a channel's contextId INSIDE their own
 * transaction — the lazy persist-back cannot participate in one.
 */
export async function computeChannelRefForCreation(
  channel: Channel,
  transaction?: Transaction,
): Promise<KnowledgeContextRef> {
  if (channel.folderId) {
    const folder = transaction
      ? await Folder.findByPk(channel.folderId, { transaction })
      : await Folder.findByPk(channel.folderId);
    if (folder && folder.slug) {
      return { userId: channel.userId, contextId: folder.slug, source: 'folder-slug' };
    }
  }
  return { userId: channel.userId, contextId: channel.id, source: 'channel-id' };
}

/** Internal alias — the pre-KC-3 name, kept so the resolution branches read unchanged. */
const computeChannelRef = computeChannelRefForCreation;

/**
 * KC-17 — read a ref straight off the registry row an entity's FK points at.
 * Returns null when the FK column was not loaded, is null, or DANGLES (row deleted under a
 * live entity). A dangling FK must never throw: this runs on the hot chat path.
 */
async function refFromForeignKey(
  instance: { id: string },
  knowledgeContextId: string | null | undefined,
  entity: 'channel' | 'widget',
): Promise<KnowledgeContextRef | null> {
  if (!hasLoadedAttribute(instance, 'knowledgeContextId') || !knowledgeContextId) {
    return null;
  }

  const kc = await KnowledgeContext.findByPk(knowledgeContextId);
  if (!kc) {
    logger.warn(
      `[knowledge-context] ${entity} FK points at a missing knowledge_contexts row; falling back`,
      { [entity === 'channel' ? 'channelId' : 'widgetId']: instance.id, knowledgeContextId },
    );
    return null;
  }

  return {
    userId: kc.userId,
    contextId: kc.contextId,
    source: 'fk',
    origin: kc.origin as ContextOrigin,
  };
}

/**
 * FK-first channel resolution (KC-17, on top of KC-09's stored-first rule).
 * The ORDER of the branches below IS the correctness argument:
 *
 *   (a) DRIFT   — the FK row and the stored `contextId` disagree: the STORED value wins.
 *                 Log, return, never write. (D-05/D-07 — the vectors are where the stored
 *                 name points; repairing a drifted row is a human's call.)
 *   (b) FK HIT  — ★ THE FAST PATH (SC-2). Zero `folders` queries, zero writes.
 *   (c) STORED  — KC-2's fast path, kept intact. Persists the FK forward.
 *   (d) COMPUTE — the only remaining `Folder.findByPk`. Persists identity + FK forward,
 *                 under BOTH gates (see persistContextForward).
 */
export async function resolveForChannel(channel: Channel): Promise<KnowledgeContextRef> {
  const fkRef = await refFromForeignKey(channel, channel.knowledgeContextId, 'channel');

  const storedRef: KnowledgeContextRef | null =
    hasLoadedAttribute(channel, 'contextId') &&
    typeof channel.contextId === 'string' &&
    channel.contextId.length > 0
      ? { userId: channel.userId, contextId: channel.contextId, source: 'stored' }
      : null;

  // ---- (a) DRIFT between the registry and the stored column. ------------------------
  if (fkRef && storedRef && fkRef.contextId !== storedRef.contextId) {
    logger.warn('context-drift', {
      channelId: channel.id,
      fk: fkRef.contextId,
      stored: storedRef.contextId,
      resolution: 'stored-wins',
    });
    // The vectors are where the STORED name points. Never "repaired" at runtime — that is a
    // human's call (D-07). Plan 03's KC-19 checker reports this as CHANNEL_DRIFT.
    return storedRef;
  }

  // ---- (b) ★ THE FK FAST PATH. Zero folder queries. This is SC-2. -------------------
  if (fkRef) {
    logger.debug('[knowledge-context] resolved channel', {
      channelId: channel.id,
      contextId: fkRef.contextId,
      source: fkRef.source,
    });
    return fkRef;
  }

  // ---- (c) STORED HIT: KC-2's fast path. Zero folder queries. -----------------------
  if (storedRef) {
    // Drift signal: the two STORED columns disagree with each other (a hand-corrupted or
    // partially-migrated row). Detectable with NO extra query — we never load the folder here,
    // so a folder RENAME is invisible on this path BY CONSTRUCTION (and that is correct: the
    // vectors are still in the collection the stored name points at).
    const storedName = channel.qdrantCollectionName;
    if (storedName) {
      const derivedName = collectionName(storedRef, 'default');
      if (storedName !== derivedName) {
        logger.warn('context-drift', {
          channelId: channel.id,
          stored: storedName,
          computed: derivedName,
          resolution: 'stored-wins',
        });
      }
    }

    logger.debug('[knowledge-context] resolved channel', {
      channelId: channel.id,
      contextId: storedRef.contextId,
      source: storedRef.source,
    });

    // Register the stored identity and link it forward. `contextId` is loaded BY DEFINITION
    // here (that is what made storedRef non-null), so Gate B is satisfied; Gate A writes the
    // FK only if that column was loaded too.
    await persistContextForward(
      channel,
      { knowledgeContextId: null },
      ['contextId'],
      {
        userId: storedRef.userId,
        contextId: storedRef.contextId,
        origin: 'channel',
        displayName: channel.name ?? null,
      },
      { entity: 'channel', id: channel.id, source: 'stored' },
    );

    return storedRef; // STORED WINS. ALWAYS. Never "repaired" at runtime (D-07).
  }

  // ---- (d) NOT STORED (or not loaded): compute the D-04 answer. ---------------------
  const ref = await computeChannelRef(channel);

  logger.debug('[knowledge-context] resolved channel', {
    channelId: channel.id,
    contextId: ref.contextId,
    source: ref.source,
  });

  // The instance may have come from a PROJECTED query. A projected read can never be allowed
  // to rewrite stored truth (B-1) — and it must not mint an FK from data it never read either.
  // derivedFrom names BOTH columns this branch consulted:
  //   - `contextId`: if it was not loaded we do not know what is stored (the KC-2 clobber);
  //   - `folderId` : if it was not loaded we read `undefined`, fell to `contextId = channel.id`,
  //                  and would persist that PLUS an FK pointing at the wrong registry row.
  await persistContextForward(
    channel,
    {
      contextId: ref.contextId,
      qdrantCollectionName: collectionName(ref, 'default'),
      knowledgeContextId: null,
    },
    ['contextId', 'folderId'],
    {
      userId: ref.userId,
      contextId: ref.contextId,
      origin: 'channel',
      displayName: channel.name ?? null,
    },
    { entity: 'channel', id: channel.id, source: ref.source },
  );

  return ref;
}

/**
 * D-04 widget rule (RULE 1 — `widget.userId` is AUTHORITATIVE; there is NO message-userId
 * override parameter, and adding one is out of contract: AMENDMENT 1, the HALT is resolved).
 *
 * A channel-bound widget resolves through its CHANNEL — carrying the CHANNEL's userId,
 * which is the F-02/F-05 fix. The channelId check comes BEFORE the userId guard on purpose:
 * a channel-bound widget with a null userId must still resolve via its channel.
 *
 * @throws if a channel-bound widget's channel row is missing (preserves today's behavior).
 * @throws if a standalone widget has no userId (preserves the kernelService/intentClassifier guards).
 */
export async function resolveForWidget(widget: Widget): Promise<KnowledgeContextRef> {
  // ---- ★ THE FK FAST PATH (KC-17/KC-18). `widget.channelId` is NOT read here. -------
  const fkRef = await refFromForeignKey(widget, widget.knowledgeContextId, 'widget');
  if (fkRef) {
    logger.debug('[knowledge-context] resolved widget', {
      widgetId: widget.id,
      contextId: fkRef.contextId,
      source: fkRef.source,
    });
    return fkRef;
  }

  // ─── LEGACY / HEAL PATH — THE ONLY PLACE `widget.channelId` DECIDES *WHICH CONTEXT* ───
  // KC-18 sanctions this: "the channel delegation happens at creation/backfill time". A widget
  // reaching here has NO FK (a row 014 could not reach, or a creation path that missed it), so
  // this IS backfill-at-read-time. Once it persists forward, channelId is never read HERE again.
  // (It is still read by collectionNameForWidget — that is NAME AUTHORITY, not resolution.)
  //
  // 🔴 KNOWN, ACCEPTED ASYMMETRY (T-24-24): on the FK fast path above, a CHANNEL-BOUND widget
  // does NOT consult its channel's stored `contextId`. So if a channel has drifted (stored
  // contextId != its registry row's contextId) the channel resolves stored-wins while its
  // widgets resolve fk-wins — they would read different collections. Accepted, deliberately:
  //   1. It cannot arise from this phase: migration 014 seeds the registry FROM the stored
  //      column, so they agree by construction. It takes a hand-edited row to create.
  //   2. Closing it would cost a `Channel.findByPk` on EVERY widget resolution — killing the
  //      FK fast path (SC-2) — and would re-couple channelId to resolution, which KC-18 forbids.
  //   3. It is DETECTED, not ignored: resolveForChannel logs `context-drift` on any channel
  //      read, and Plan 03's KC-19 checker reports it as CHANNEL_DRIFT (a violation). Repair is
  //      a human's decision (D-07).
  if (widget.channelId) {
    const channel = await Channel.findByPk(widget.channelId);
    if (!channel) {
      throw new Error(`Channel not found for widget ${widget.id}: ${widget.channelId}`);
    }
    const channelRef = await resolveForChannel(channel);
    const ref: KnowledgeContextRef = { ...channelRef, source: 'channel-of-widget' };

    // KC-15: link the widget to the CHANNEL's registry row — never one of its own.
    await persistContextForward(
      widget,
      { knowledgeContextId: null },
      ['channelId'],
      {
        userId: channelRef.userId,
        contextId: channelRef.contextId,
        origin: 'channel',
        displayName: channel.name ?? null,
      },
      { entity: 'widget', id: widget.id, source: 'channel-of-widget' },
    );

    return ref;
  }

  if (!widget.userId) {
    throw new Error(`Widget ${widget.id} must have a userId for context resolution`);
  }

  const ref: KnowledgeContextRef = {
    userId: widget.userId,
    contextId: widget.slug || widget.id,
    source: widget.slug ? 'widget-slug' : 'widget-id',
  };

  // derivedFrom names BOTH columns consulted: a widget projected without `slug` computes
  // `contextId = widget.id` and would FK itself to the WRONG row; one projected without
  // `channelId` cannot even know it belongs on this branch.
  await persistContextForward(
    widget,
    { knowledgeContextId: null },
    ['channelId', 'slug'],
    {
      userId: ref.userId,
      contextId: ref.contextId,
      origin: widget.isDemo ? 'demo' : 'widget',
      displayName: widget.name ?? null,
    },
    { entity: 'widget', id: widget.id, source: ref.source },
  );

  return ref;
}

/**
 * RULE 2 — the stored-column precedence contract. THIS is what read/delete sites call.
 * See the file header: the scoping (channel-bound => channel wins; standalone => stored
 * wins) is deliberate. Do not "simplify" it away.
 */
export async function collectionNameForWidget(
  widget: Widget,
  type: CollectionType,
): Promise<string> {
  const ref = await resolveForWidget(widget);
  const computed = collectionName(ref, type);
  const computedDefault = collectionName(ref, 'default');
  const stored = widget.qdrantCollectionName;

  // ─────────────────────────────────────────────────────────────────────────────
  // 🔴 THE NAME-AUTHORITY PARTITION. KEYED ON THE **WIDGET**, NEVER ON `ref.origin`.
  //
  // `origin` is a property of the shared context ROW; channel-boundness is a property of the
  // WIDGET. A STANDALONE widget can legitimately point at an `origin='channel'` row (migration
  // 014's slug-collision class). Keying on `origin` would hand that widget the CHANNEL's
  // computed name, discard its stored one — and the stored column is the ONLY record of where
  // a standalone widget's vectors physically live. Its content would be orphaned.
  //
  // `widget.channelId` is legitimate here. KC-18 demotes channelId from CONTEXT RESOLUTION
  // (which contextId you get — that is the FK's job now, above). It does NOT demote it from
  // NAME AUTHORITY (which source wins: computed vs stored). Different questions.
  // ─────────────────────────────────────────────────────────────────────────────
  const channelIdLoaded = hasLoadedAttribute(widget, 'channelId');

  if (ref.source === 'fk' && !channelIdLoaded) {
    // We cannot tell a channel-bound widget from a standalone one. Fall back to
    // `channelBound = false` (stored-wins) — the conservative, pre-phase-identical answer, since
    // today's resolveForWidget also treats an unloaded channelId as standalone. Warn loudly so
    // the missing projection is visible (every widget projection reaching this function must
    // select channelId).
    logger.warn('[knowledge-context] collectionNameForWidget: channelId not loaded; assuming standalone', {
      widgetId: widget.id,
    });
  }

  const channelBound =
    ref.source === 'channel-of-widget' ||                              // legacy heal path (no FK yet)
    (ref.source === 'fk' && channelIdLoaded && widget.channelId != null); // FK path — SAME widget-kind partition

  // (a) CHANNEL-BOUND: the channel's collection is authoritative (F-02/F-05).
  //     A stored widget-slug name here is the F-05 bug — no data ever lived under it.
  if (channelBound) {
    if (stored && stored !== computedDefault) {
      logger.warn('context-drift', {
        widgetId: widget.id,
        stored,
        computed: computedDefault,
        resolution: 'channel-authoritative',
      });
    }
    return computed;
  }

  // (b) STANDALONE: the stored column wins — it is the only record of where the vectors
  //     actually live. THIS IS THE ADOPTED-DEMO SHIELD (D-07).
  if (!stored) {
    return computed;
  }

  if (stored !== computedDefault) {
    logger.warn('context-drift', {
      widgetId: widget.id,
      stored,
      computed: computedDefault,
      resolution: 'stored-wins',
    });
  }

  if (type === 'default') {
    return stored;
  }

  // Memory sibling: derive from the STORED prefix so the (default, memory) pair stays
  // coherent with wherever the stored default actually points. Note this is a slice of
  // the stored value, NOT a `cc-` template — KC-05/D-03 is unaffected.
  return stored.endsWith(DEFAULT_SUFFIX)
    ? `${stored.slice(0, -DEFAULT_SUFFIX.length)}-${type}`
    : computed;
}

/** A folder's context, built directly from a known slug. */
export function refForFolder(userId: string, folderSlug: string): KnowledgeContextRef {
  return { userId, contextId: folderSlug, source: 'folder-slug' };
}

/** The literal `'default'` contextId the document-ingest path uses when there is no valid folder. */
export function refForDocumentDefault(userId: string): KnowledgeContextRef {
  return { userId, contextId: 'default', source: 'document-default' };
}
