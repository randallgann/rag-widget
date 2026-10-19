/**
 * The harness's own oracle — INSIDE Jest.
 *
 * `matchesWhere` is a mock judging a mock. Without this file it is verified by nothing, and every green
 * result in Phase 25 rests on it. (The oracle OUTSIDE Jest — real Sequelize, real Postgres — is
 * `scripts/validate-f04-queries.sh`. If the two ever disagree, THE FAKE IS WRONG.)
 *
 * It also gates THE GATES: `assertSeedSanity` and `assertDiscriminating` are proven to THROW on a
 * degraded fixture, so an empty-bodied gate — which would pass every check in this phase — cannot hide.
 */

import { describe, it, expect } from '@jest/globals';
import { Op } from 'sequelize';
import {
  matchesWhere,
  makeModelFake,
  seedOwnership,
  buggyRule,
  fixedRule,
  assertSeedSanity,
  assertDiscriminating,
  OwnershipFixture,
} from '../../helpers/ownershipFixture';

const idsOf = (rows: Array<Record<string, unknown>>): string[] =>
  rows.map((r) => r.id as string).sort();

describe('matchesWhere — the truth table (a hand-written claim about Sequelize)', () => {
  const fixture = seedOwnership();
  const widgets = fixture.widgets as unknown as Array<Record<string, unknown>>;
  // UA's widget rows: WA1 (ch1, ua) · WA2 (standalone, ua) · WA3 (standalone, ua) · WA4 (ch1, userId NULL)
  const uaRows = widgets.filter((w) => ['wa1', 'wa2', 'wa3', 'wa4'].includes(w.id as string));

  it('{ channelId: [] } matches NOTHING — Sequelize renders IN (NULL)', () => {
    // 🔴 THE widgetController MECHANISM. Not even WA2/WA3 (channelId IS NULL) match:
    // `channel_id IN (NULL)` is NULL, never TRUE.
    const hits = uaRows.filter((r) => matchesWhere(r, { channelId: [] }));
    expect(hits).toHaveLength(0);
  });

  it('{ channelId: ["ch1"] } matches exactly WA1 and WA4', () => {
    const hits = uaRows.filter((r) => matchesWhere(r, { channelId: ['ch1'] }));
    expect(idsOf(hits)).toEqual(['wa1', 'wa4']);
  });

  it('{ Op.or: [{ userId: "ua" }, { channelId: [] }] } matches WA1, WA2, WA3 — WA4 ABSENT', () => {
    // Proves the OR is really an OR *and* that the empty channel arm really matches nothing:
    // WA4's userId is null, so with a dead channel arm it drops out.
    const hits = uaRows.filter((r) => matchesWhere(r, { [Op.or]: [{ userId: 'ua' }, { channelId: [] }] }));
    expect(idsOf(hits)).toEqual(['wa1', 'wa2', 'wa3']);
  });

  it('{ Op.or: [{ userId: "ua" }, { channelId: ["ch1","ch2"] }] } matches all four', () => {
    const hits = uaRows.filter((r) =>
      matchesWhere(r, { [Op.or]: [{ userId: 'ua' }, { channelId: ['ch1', 'ch2'] }] })
    );
    expect(idsOf(hits)).toEqual(['wa1', 'wa2', 'wa3', 'wa4']);
  });

  it('{ channelId: null } matches the standalone rows only', () => {
    const hits = widgets.filter((r) => matchesWhere(r, { channelId: null }));
    expect(idsOf(hits)).toEqual(['wa2', 'wa3', 'wb1', 'wb2']);
  });

  it('a scalar clause with several keys is an AND', () => {
    const hits = widgets.filter((r) => matchesWhere(r, { userId: 'ua', channelId: 'ch1' }));
    expect(idsOf(hits)).toEqual(['wa1']);
  });

  it('an unsupported operator THROWS rather than being silently ignored', () => {
    expect(() => matchesWhere({ id: 'x' }, { [Op.like]: 'y' })).toThrow(/unsupported operator/);
  });

  it('findAll returns CLONES — mutating a result must not corrupt the fixture', async () => {
    const f = seedOwnership();
    const fake = makeModelFake(f.widgets as unknown as Array<Record<string, unknown>>);
    const rows = await fake.findAll({ where: { id: 'wa1' } });
    (rows[0] as Record<string, unknown>).name = 'MUTATED';
    expect(f.widgets.find((w) => w.id === 'wa1')!.name).toBe('WA1 channel-bound');
  });

  it('count and findAll agree on the same where-clause', async () => {
    const f = seedOwnership();
    const fake = makeModelFake(f.widgets as unknown as Array<Record<string, unknown>>);
    const where = { [Op.or]: [{ userId: 'ua' }, { channelId: ['ch1', 'ch2'] }] };
    expect(await fake.count({ where })).toBe(4);
    expect(await fake.findAll({ where })).toHaveLength(4);
  });
});

describe('the fixture arithmetic — EXACT literals, so a drifted fixture cannot hide', () => {
  const f = seedOwnership();

  it('UA: buggy 2, fixed 4', () => {
    expect(buggyRule(f, 'ua')).toBe(2);
    expect(fixedRule(f, 'ua')).toBe(4);
  });

  it('UB (zero channels): buggy 0, fixed 2', () => {
    expect(buggyRule(f, 'ub')).toBe(0);
    expect(fixedRule(f, 'ub')).toBe(2);
  });

  it('UC (the CONTROL): buggy 1 === fixed 1 — the fix changes nothing here', () => {
    expect(buggyRule(f, 'uc')).toBe(1);
    expect(fixedRule(f, 'uc')).toBe(1);
  });
});

describe('THE GATES ARE THEMSELVES GATED — each must THROW on a degraded fixture', () => {
  const emptyFixture = (): OwnershipFixture => ({
    users: [],
    channels: [],
    widgets: [],
    videos: [],
    contentSources: [],
    knowledgeContexts: [],
  });

  it('assertSeedSanity THROWS on an EMPTY fixture (the empty-fixture trap)', () => {
    expect(() => assertSeedSanity(emptyFixture())).toThrow(/SEED SANITY FAILED/);
  });

  it('assertSeedSanity THROWS when UA has no standalone widgets', () => {
    const f = seedOwnership();
    f.widgets = f.widgets.filter((w) => !['wa2', 'wa3'].includes(w.id));
    expect(() => assertSeedSanity(f)).toThrow(/SEED SANITY FAILED/);
  });

  it('assertDiscriminating THROWS when UA has no standalone widgets (buggy === fixed)', () => {
    const f = seedOwnership();
    f.widgets = f.widgets.filter((w) => !['wa2', 'wa3'].includes(w.id));
    // With WA2/WA3 gone, buggyRule(ua) === fixedRule(ua) === 2 and the suite would pass IDENTICALLY
    // before and after the F-04 fix.
    expect(buggyRule(f, 'ua')).toBe(fixedRule(f, 'ua'));
    expect(() => assertDiscriminating(f)).toThrow(/DISCRIMINATION FAILED/);
  });

  it('assertDiscriminating THROWS when a standalone widget is added to UC (the control stops being a control)', () => {
    const f = seedOwnership();
    f.widgets.push({
      id: 'wc2',
      name: 'WC2 standalone',
      userId: 'uc',
      channelId: null,
      knowledgeContextId: null,
      slug: 'wc2-slug',
      status: 'active',
    });
    expect(() => assertDiscriminating(f)).toThrow(/fixedRule\(uc\) === 2, expected exactly 1/);
  });

  it('assertSeedSanity THROWS when UB gains a channel (the zero-channel SHORT-CIRCUIT case disappears)', () => {
    const f = seedOwnership();
    f.channels.push({
      id: 'ch5',
      name: 'UB Channel',
      userId: 'ub',
      kind: 'channel',
      status: 'active',
      contextId: 'ub-ctx',
      knowledgeContextId: 'kc5',
    });
    // NOTE — the division of labour between the two gates, learned by executing this:
    // an EMPTY channel for UB leaves the ARITHMETIC untouched (buggy `IN ('ch5')` still matches no
    // widget, so it is still 0 vs 2) and `assertDiscriminating` therefore, CORRECTLY, does not fire.
    // What such a fixture loses is the `channelIds.length > 0 ? … : 0` SHORT-CIRCUIT case itself —
    // a structural property, which is `assertSeedSanity`'s job.
    expect(buggyRule(f, 'ub')).toBe(0);
    expect(fixedRule(f, 'ub')).toBe(2);
    expect(() => assertDiscriminating(f)).not.toThrow();
    expect(() => assertSeedSanity(f)).toThrow(/UB must own ZERO channels/);
  });

  it('BOTH gates pass on the real fixture (otherwise the throws above prove nothing)', () => {
    expect(() => assertSeedSanity(seedOwnership())).not.toThrow();
    expect(() => assertDiscriminating(seedOwnership())).not.toThrow();
  });
});
