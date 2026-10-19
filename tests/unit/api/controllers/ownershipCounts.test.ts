/**
 * F-04 — ALL THREE SITES.
 *
 * The spec (KC-20) names two. There are three:
 *   1. dashboardController.getDashboardStats  — count,  short-circuits to 0 on zero channels
 *   2. dashboardController.getUserWidgets     — list,   short-circuits to [] on zero channels
 *   3. widgetController.getWidgets            — list,   NO short-circuit: passes [] to Sequelize,
 *      which renders `IN (NULL)` and matches nothing. Same visible outcome, DIFFERENT mechanism.
 *      This is the endpoint behind the /widgets page — the user-visible one.
 *
 * Every model here is wired to a where-EVALUATING fake (tests/helpers/ownershipFixture.ts), not to a
 * canned `jest.fn()`. A canned mock returns the same number for the buggy and the fixed query, which is
 * precisely how a count test can be green while proving nothing.
 */

import { describe, it, expect, beforeAll, beforeEach, jest } from '@jest/globals';

// ---- mocks BEFORE the controller imports (the house order, per channelController.test.ts) ----

jest.mock('@/config/db', () => ({
  __esModule: true,
  default: {
    define: jest.fn(),
    sync: jest.fn(),
    authenticate: jest.fn(),
    transaction: jest.fn(),
    models: {},
  },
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

// widgetController's other collaborators — factories, so the real modules never load.
jest.mock('@/services/widget/widgetService', () => ({ __esModule: true, widgetService: {} }));
jest.mock('@/services/kernel/kernelService', () => ({ __esModule: true, kernelService: {} }));
jest.mock('@/services/context/knowledgeContextResolver', () => ({
  __esModule: true,
  resolveForChannel: jest.fn(),
  ensureKnowledgeContext: jest.fn(),
}));
jest.mock('@/db/models/ApiKey', () => ({ __esModule: true, default: {} }));

// 🔴 The models are wired to the WHERE-EVALUATING fake, sharing ONE memoized fixture with the test body.
//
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
/* eslint-enable @typescript-eslint/no-var-requires */

import { getDashboardStats, getUserWidgets } from '@/api/controllers/dashboardController';
import { getWidgets } from '@/api/controllers/widgetController';
import { userService } from '@/services/userService';
import Channel from '@/db/models/Channel';
import {
  sharedFixture,
  assertSeedSanity,
  assertDiscriminating,
} from '../../../helpers/ownershipFixture';

const fixture = sharedFixture();
const mockGetUserByAuth0Id = userService.getUserByAuth0Id as unknown as jest.Mock;

const makeReq = (auth0Id: string | null) => ({ user: auth0Id ? { userId: auth0Id } : undefined }) as any;
const makeRes = () => ({ status: jest.fn().mockReturnThis(), json: jest.fn() }) as any;
const payloadOf = (res: any) => res.json.mock.calls[0][0].data;
const idsOf = (widgets: Array<{ id: string }>) => widgets.map((w) => w.id).sort();

describe('F-04 — standalone widgets are owned via user_id, at all three sites', () => {
  // 🔴 BOTH GATES. Without these, every assertion below could be passing against an empty or
  // non-discriminating fixture — i.e. proving nothing. (grep-enforced by the plan's <verify>.)
  beforeAll(() => {
    assertSeedSanity(fixture);
    assertDiscriminating(fixture);
  });

  let next: jest.Mock;

  beforeEach(() => {
    jest.clearAllMocks();
    next = jest.fn();
    mockGetUserByAuth0Id.mockImplementation(async (auth0Id: unknown) => {
      const u = fixture.users.find((x) => x.auth0Id === auth0Id);
      return u ?? null;
    });
  });

  // ---------------------------------------------------------------------
  // Site 1 — dashboardController.getDashboardStats (COUNT)
  // ---------------------------------------------------------------------
  describe('dashboardController.getDashboardStats', () => {
    it('widgetCount includes standalone widgets (UA: 4)', async () => {
      const res = makeRes();
      await getDashboardStats(makeReq('auth0|ua'), res, next);
      // WA1 (channel-bound) + WA2, WA3 (standalone) + WA4 (legacy, user_id NULL) = 4. Today: 2.
      expect(payloadOf(res).widgetCount).toBe(4);
      expect(next).not.toHaveBeenCalled();
    });

    it('UB with zero channels → widgetCount 2 (the short-circuit returns 0 without running a query)', async () => {
      const res = makeRes();
      await getDashboardStats(makeReq('auth0|ub'), res, next);
      expect(payloadOf(res).widgetCount).toBe(2);
      expect(payloadOf(res).channelCount).toBe(0);
    });

    it('CONTROL — UC is unchanged by the fix: widgetCount 1', async () => {
      const res = makeRes();
      await getDashboardStats(makeReq('auth0|uc'), res, next);
      expect(payloadOf(res).widgetCount).toBe(1);
    });

    it('videoCount for UA is 5 before AND after — the fix must not disturb the video path', async () => {
      const res = makeRes();
      await getDashboardStats(makeReq('auth0|ua'), res, next);
      expect(payloadOf(res).videoCount).toBe(5);
      expect(payloadOf(res).channelCount).toBe(2);
    });

    it('videoCount for UB (zero channels) stays 0 — the VIDEO short-circuit is correct and must survive', async () => {
      const res = makeRes();
      await getDashboardStats(makeReq('auth0|ub'), res, next);
      expect(payloadOf(res).videoCount).toBe(0);
    });

    it('issue #14 R1: channelCount counts kind = channel only, so API collections are not channels', async () => {
      const countSpy = jest.spyOn(Channel, 'count');
      try {
        await getDashboardStats(makeReq('auth0|ua'), makeRes(), next);
        expect(countSpy).toHaveBeenCalledWith({ where: { userId: 'ua', kind: 'channel' } });
      } finally {
        countSpy.mockRestore();
      }
    });
  });

  // ---------------------------------------------------------------------
  // Site 2 — dashboardController.getUserWidgets (LIST)
  // ---------------------------------------------------------------------
  describe('dashboardController.getUserWidgets', () => {
    it('getUserWidgets returns standalone widgets (UA: WA1..WA4)', async () => {
      const res = makeRes();
      await getUserWidgets(makeReq('auth0|ua'), res, next);
      expect(idsOf(payloadOf(res).widgets)).toEqual(['wa1', 'wa2', 'wa3', 'wa4']);
      expect(next).not.toHaveBeenCalled();
    });

    it('getUserWidgets for UB (zero channels) returns WB1, WB2 — not []', async () => {
      const res = makeRes();
      await getUserWidgets(makeReq('auth0|ub'), res, next);
      expect(idsOf(payloadOf(res).widgets)).toEqual(['wb1', 'wb2']);
    });

    it('CONTROL — UC: exactly [WC1]', async () => {
      const res = makeRes();
      await getUserWidgets(makeReq('auth0|uc'), res, next);
      expect(idsOf(payloadOf(res).widgets)).toEqual(['wc1']);
    });
  });

  // ---------------------------------------------------------------------
  // Site 3 — widgetController.getWidgets (GET /api/widgets — THE LIST BUG)
  // ---------------------------------------------------------------------
  describe('widgetController.getWidgets (GET /api/widgets)', () => {
    it('GET /api/widgets lists standalone widgets (UA: WA1..WA4)', async () => {
      const res = makeRes();
      await getWidgets(makeReq('auth0|ua'), res, next);
      expect(idsOf(payloadOf(res).widgets)).toEqual(['wa1', 'wa2', 'wa3', 'wa4']);
      expect(next).not.toHaveBeenCalled();
    });

    it('UB list is not empty — [] → IN (NULL) matches nothing (the mechanism, no short-circuit here)', async () => {
      const res = makeRes();
      await getWidgets(makeReq('auth0|ub'), res, next);
      expect(idsOf(payloadOf(res).widgets)).toEqual(['wb1', 'wb2']);
    });

    it('CONTROL — UC: exactly [WC1]', async () => {
      const res = makeRes();
      await getWidgets(makeReq('auth0|uc'), res, next);
      expect(idsOf(payloadOf(res).widgets)).toEqual(['wc1']);
    });
  });

  // ---------------------------------------------------------------------
  // Invariants that must hold BEFORE and AFTER the fix
  // ---------------------------------------------------------------------
  describe('legacy + cross-tenant invariants', () => {
    it('LEGACY: WA4 (user_id NULL, channel_id → UA channel) is counted and listed — the OR channel arm', async () => {
      const res = makeRes();
      await getUserWidgets(makeReq('auth0|ua'), res, next);
      const ids = idsOf(payloadOf(res).widgets);
      // A "simplification" to a userId-only query would silently drop this row.
      expect(ids).toContain('wa4');
      expect(fixture.widgets.find((w) => w.id === 'wa4')!.userId).toBeNull();
    });

    it('CROSS-TENANT: UA results contain no widget of UB or UC (count, list, and /api/widgets)', async () => {
      const foreign = ['wb1', 'wb2', 'wc1'];

      const resList = makeRes();
      await getUserWidgets(makeReq('auth0|ua'), resList, next);
      expect(idsOf(payloadOf(resList).widgets).filter((id) => foreign.includes(id))).toEqual([]);

      const resWidgets = makeRes();
      await getWidgets(makeReq('auth0|ua'), resWidgets, next);
      expect(idsOf(payloadOf(resWidgets).widgets).filter((id) => foreign.includes(id))).toEqual([]);

      const resStats = makeRes();
      await getDashboardStats(makeReq('auth0|ua'), resStats, next);
      // 4 is UA's ENTIRE estate — if a foreign widget leaked in, this would be 5+.
      expect(payloadOf(resStats).widgetCount).toBe(4);
    });
  });
});
