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
 * PRECEDENCE IS SCOPED BY WIDGET KIND, and the scoping is deliberate:
 *   - standalone widget (channelId null) -> the STORED name wins (the shield above).
 *   - channel-bound widget              -> the CHANNEL's computed name wins. A stored
 *     widget-slug name on a channel-bound widget IS the F-05 bug — no data ever lived
 *     under it, because ingest has always written channel-bound content into the
 *     channel's collection. Honoring it would re-introduce F-02 through the fix itself.
 *
 * CROSS-SERVICE CONTRACT: the unit that crosses the wire is the (userId, contextId)
 * PAIR, never the collection name. chat-copilot rebuilds the name independently via
 * QdrantCollectionName.ToString() (webapi/Models/Storage/QdrantCollectionName.cs), so
 * collectionName() output MUST stay byte-identical to it (INV-KC) — that is what
 * normalizeId() mirrors. Wire payloads (ChatCopilotImportRequest.channelId, the kernel
 * `contextId`) always carry the RAW `ref.contextId` — never a normalized or prefixed value.
 */

import Channel from '../../db/models/Channel';
import Folder from '../../db/models/Folder';
import Widget from '../../db/models/Widget';
import { logger } from '../../config/logger';

/** The two Qdrant collection flavours chat-copilot maintains per context. */
export type CollectionType = 'default' | 'memory';

/**
 * How a context was derived. Provenance only — for logging and drift detection.
 * NEVER branch routing logic on this outside of this module.
 */
export type ContextSource =
  | 'folder-slug'
  | 'channel-id'
  | 'widget-slug'
  | 'widget-id'
  | 'channel-of-widget'
  | 'document-default';

/** The resolved knowledge context. `(userId, contextId)` is the cross-service unit. */
export interface KnowledgeContextRef {
  userId: string;
  contextId: string;
  source: ContextSource;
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
 * D-04 channel rule: a foldered channel resolves to its folder slug; a folderless
 * channel (or one whose folder row is missing / has a null-or-empty slug) falls back
 * to the raw channel id — the legacy branch F-03 requires.
 */
export async function resolveForChannel(channel: Channel): Promise<KnowledgeContextRef> {
  if (channel.folderId) {
    const folder = await Folder.findByPk(channel.folderId);
    if (folder && folder.slug) {
      const ref: KnowledgeContextRef = {
        userId: channel.userId,
        contextId: folder.slug,
        source: 'folder-slug',
      };
      logger.debug('[knowledge-context] resolved channel', {
        channelId: channel.id,
        contextId: ref.contextId,
        source: ref.source,
      });
      return ref;
    }
  }

  const ref: KnowledgeContextRef = {
    userId: channel.userId,
    contextId: channel.id,
    source: 'channel-id',
  };
  logger.debug('[knowledge-context] resolved channel', {
    channelId: channel.id,
    contextId: ref.contextId,
    source: ref.source,
  });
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
  if (widget.channelId) {
    const channel = await Channel.findByPk(widget.channelId);
    if (!channel) {
      throw new Error(`Channel not found for widget ${widget.id}: ${widget.channelId}`);
    }
    const channelRef = await resolveForChannel(channel);
    return { ...channelRef, source: 'channel-of-widget' };
  }

  if (!widget.userId) {
    throw new Error(`Widget ${widget.id} must have a userId for context resolution`);
  }

  return {
    userId: widget.userId,
    contextId: widget.slug || widget.id,
    source: widget.slug ? 'widget-slug' : 'widget-id',
  };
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

  // (a) CHANNEL-BOUND: the channel's collection is authoritative (F-02/F-05).
  //     A stored widget-slug name here is the F-05 bug — no data ever lived under it.
  if (ref.source === 'channel-of-widget') {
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
