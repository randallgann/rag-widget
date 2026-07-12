/**
 * KC-20 — GET /api/overview.
 *
 * Every assertion here names SPECIFIC ids and SPECIFIC numbers against a fixture with ACTUAL rows.
 * `toBeDefined()` / `Array.isArray()` / "next was not called" are never the only check in a test:
 * all three are equally true of an endpoint that returns an empty payload for a user who owns things.
 */

import { describe, it, expect, beforeAll, beforeEach, jest } from '@jest/globals';

jest.mock('@/config/db', () => ({
  __esModule: true,
  default: { define: jest.fn(), sync: jest.fn(), authenticate: jest.fn(), transaction: jest.fn(), models: {} },
}));

jest.mock('@/config/logger', () => ({
  __esModule: true,
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

jest.mock('@/config/environment', () => ({
  __esModule: true,
  config: {
    auth: {
      jwtSecret: 'test-secret',
      auth0: { domain: 'test.auth0.com', clientId: 'x', clientSecret: 'y', audience: 'z', callbackUrl: 'http://localhost:3001/callback' },
    },
    database: { host: 'localhost', port: 5432, username: 't', password: 't', database: 't' },
  },
}));

jest.mock('@/services/userService', () => ({
  __esModule: true,
  userService: { getUserByAuth0Id: jest.fn() },
}));

// The require()s are REQUIRED, not laziness: jest hoists jest.mock factories ABOVE the import block, so
// referencing an imported binding inside one is a temporal-dead-zone error. `sharedFixture()` is memoized,
// so these requires and the test body's import resolve to the SAME rows.
/* eslint-disable @typescript-eslint/no-var-requires */
jest.mock('@/db/models/Channel', () => ({
  __esModule: true,
  default: require('../../../helpers/ownershipFixture').makeModelFakes().Channel,
}));
jest.mock('@/db/models/Widget', () => ({
  __esModule: true,
  default: require('../../../helpers/ownershipFixture').makeModelFakes().Widget,
}));
jest.mock('@/db/models/Video', () => ({
  __esModule: true,
  default: require('../../../helpers/ownershipFixture').makeModelFakes().Video,
}));
jest.mock('@/db/models/ContentSource', () => ({
  __esModule: true,
  default: require('../../../helpers/ownershipFixture').makeModelFakes().ContentSource,
}));
jest.mock('@/db/models/KnowledgeContext', () => ({
  __esModule: true,
  default: require('../../../helpers/ownershipFixture').makeModelFakes().KnowledgeContext,
}));
/* eslint-enable @typescript-eslint/no-var-requires */

import { getOverview } from '@/api/controllers/overviewController';
import { userService } from '@/services/userService';
import { logger } from '@/config/logger';
import {
  sharedFixture,
  assertSeedSanity,
  assertDiscriminating,
} from '../../../helpers/ownershipFixture';

const fixture = sharedFixture();
const mockGetUserByAuth0Id = userService.getUserByAuth0Id as unknown as jest.Mock;
const mockWarn = logger.warn as unknown as jest.Mock;

const makeReq = (auth0Id: string | null) => ({ user: auth0Id ? { userId: auth0Id } : undefined }) as any;
const makeRes = () => ({ status: jest.fn().mockReturnThis(), json: jest.fn() }) as any;
const payloadOf = (res: any) => res.json.mock.calls[0][0].data;

describe('GET /api/overview (KC-20) — the ownership tree, read from STORED identity', () => {
  // Both gates. An empty or non-discriminating fixture would make every assertion below vacuous.
  beforeAll(() => {
    assertSeedSanity(fixture);
    assertDiscriminating(fixture);
  });

  let next: jest.Mock;

  beforeEach(() => {
    jest.clearAllMocks();
    next = jest.fn();
    mockGetUserByAuth0Id.mockImplementation(async (auth0Id: unknown) => {
      return fixture.users.find((u) => u.auth0Id === auth0Id) ?? null;
    });
  });

  describe('UA — 2 channels (CH1 3 videos + WA1/WA4, CH2 2 videos + none), 2 standalone widgets', () => {
    it('contexts has exactly one entry per channel, in a stable order', async () => {
      const res = makeRes();
      await getOverview(makeReq('auth0|ua'), res, next);
      const { contexts } = payloadOf(res);
      expect(contexts).toHaveLength(2);
      expect(contexts.map((c: any) => c.channel.id)).toEqual(['ch1', 'ch2']);
      expect(next).not.toHaveBeenCalled();
    });

    it('contexts[0] carries the STORED identity and CH1\'s widgets — displayName ≠ channel.name BY DESIGN', async () => {
      const res = makeRes();
      await getOverview(makeReq('auth0|ua'), res, next);
      const ctx = payloadOf(res).contexts[0];

      expect(ctx.knowledgeContextId).toBe('kc1');   // the FK (phase 24), read not recomputed
      expect(ctx.contextId).toBe('ai-news');        // channels.context_id (phase 23), read not recomputed
      // 🔴 'AI News' (the KC row's displayName) is NOT 'UC Berkeley AI' (the channel's name). If these
      // ever coincide, "always use the channel name" becomes an undetectable mutation.
      expect(ctx.displayName).toBe('AI News');
      expect(ctx.channel).toEqual({ id: 'ch1', name: 'UC Berkeley AI', videoCount: 3, status: 'active' });
      expect(ctx.widgets.map((w: any) => w.id).sort()).toEqual(['wa1', 'wa4']);
    });

    it('contexts[1] falls back to the CHANNEL name when the KC row has displayName: null', async () => {
      const res = makeRes();
      await getOverview(makeReq('auth0|ua'), res, next);
      const ctx = payloadOf(res).contexts[1];

      expect(ctx.knowledgeContextId).toBe('kc2');
      expect(ctx.displayName).toBe('Claude');       // kc2.displayName is null -> the channel's name
      expect(ctx.channel.videoCount).toBe(2);
      expect(ctx.widgets).toEqual([]);              // a channel with NO widgets — a real shape
    });

    it('every widget under contexts[*] is typed channel-based', async () => {
      const res = makeRes();
      await getOverview(makeReq('auth0|ua'), res, next);
      const all = payloadOf(res).contexts.flatMap((c: any) => c.widgets);
      expect(all).toHaveLength(2);
      expect(all.every((w: any) => w.type === 'channel-based')).toBe(true);
      expect(all.map((w: any) => w.status)).toEqual(['active', 'active']);
    });

    it('standaloneWidgets is exactly [WA2, WA3] with REAL contentSourceCounts (3 and 0)', async () => {
      const res = makeRes();
      await getOverview(makeReq('auth0|ua'), res, next);
      const sw = payloadOf(res).standaloneWidgets;

      expect(sw.map((w: any) => w.id)).toEqual(['wa2', 'wa3']);
      expect(sw.find((w: any) => w.id === 'wa2')).toEqual({
        id: 'wa2', name: 'WA2 standalone', slug: 'wa2-slug', contentSourceCount: 3,
      });
      // ZERO, and it must be the number 0 — not undefined, not '—'.
      expect(sw.find((w: any) => w.id === 'wa3').contentSourceCount).toBe(0);
    });

    it('counts = { channels: 2, widgets: 4, standaloneWidgets: 2, videos: 5 } — widgets is ALL owned', async () => {
      const res = makeRes();
      await getOverview(makeReq('auth0|ua'), res, next);
      // counts.widgets (4) is the same number the F-04-fixed getDashboardStats.widgetCount returns.
      expect(payloadOf(res).counts).toEqual({
        channels: 2, widgets: 4, standaloneWidgets: 2, videos: 5,
      });
    });

    it('CROSS-TENANT: no widget of UB or UC appears anywhere in UA\'s payload', async () => {
      const res = makeRes();
      await getOverview(makeReq('auth0|ua'), res, next);
      const data = payloadOf(res);
      const seen = [
        ...data.contexts.flatMap((c: any) => c.widgets.map((w: any) => w.id)),
        ...data.standaloneWidgets.map((w: any) => w.id),
      ];
      expect(seen.filter((id) => ['wb1', 'wb2', 'wc1'].includes(id))).toEqual([]);
      expect(data.contexts.map((c: any) => c.channel.id)).not.toContain('ch3');
    });
  });

  describe('UB — zero channels, two standalone widgets', () => {
    it('contexts is [] (a RESULT) while standaloneWidgets has 2 entries (which is what proves it RAN)', async () => {
      const res = makeRes();
      await getOverview(makeReq('auth0|ub'), res, next);
      const data = payloadOf(res);

      expect(data.contexts).toEqual([]);
      expect(data.standaloneWidgets.map((w: any) => w.id)).toEqual(['wb1', 'wb2']);
      expect(data.counts).toEqual({ channels: 0, widgets: 2, standaloneWidgets: 2, videos: 0 });
    });
  });

  describe('UN — a channel the 013/014 backfill could not reach', () => {
    it('emits null identity and WARNS — it must NEVER derive a value', async () => {
      const res = makeRes();
      await getOverview(makeReq('auth0|un'), res, next);
      const ctx = payloadOf(res).contexts[0];

      expect(ctx.contextId).toBeNull();
      expect(ctx.knowledgeContextId).toBeNull();
      // The channel is still shown, named, and counted — just without a materialized identity.
      expect(ctx.channel).toEqual({ id: 'ch4', name: 'Orphan Channel', videoCount: 0, status: 'active' });
      expect(ctx.displayName).toBe('Orphan Channel');

      expect(mockWarn).toHaveBeenCalledWith(
        'overview: channel has unmaterialized knowledge-context identity',
        { channelId: 'ch4' }
      );
    });

    it('does NOT warn for a channel whose identity IS materialized', async () => {
      const res = makeRes();
      await getOverview(makeReq('auth0|ua'), res, next);
      expect(mockWarn).not.toHaveBeenCalled();
    });
  });

  describe('auth', () => {
    it('unauthenticated → 401 via next(AppError)', async () => {
      const res = makeRes();
      await getOverview(makeReq(null), res, next);
      expect(res.json).not.toHaveBeenCalled();
      expect(next).toHaveBeenCalledTimes(1);
      expect((next.mock.calls[0][0] as any).statusCode).toBe(401);
    });

    it('unknown user → 404 via next(AppError)', async () => {
      const res = makeRes();
      await getOverview(makeReq('auth0|nobody'), res, next);
      expect(res.json).not.toHaveBeenCalled();
      expect((next.mock.calls[0][0] as any).statusCode).toBe(404);
    });
  });
});
