import { describe, it, expect } from '@jest/globals';
import {
  billableMinutes,
  DEFAULT_PRICING,
  loadPricingConfig,
  microsToUsdString,
  priceIngest,
  PricingConfig,
  publicQueryFee,
  queryFee,
  queryFeeFor,
  usdToMicros,
} from '../../../../src/services/pricing/pricingService';

// Explicit rates so these tests never depend on the defaults (which have their own tests).
const RATES: PricingConfig = { standardUsdPerMinMicros: 100_000, whisperUsdPerMinMicros: 250_000, queryUsdMicros: 50_000, publicQueryUsdMicros: 20_000 };

describe('billableMinutes', () => {
  it.each([
    [59, 1],
    [60, 1],
    [61, 2],
    [119, 2],
    [120, 2],
    [3601, 61],
    [0.5, 1],
  ])('%s s -> %s min', (seconds, minutes) => {
    expect(billableMinutes(seconds)).toBe(minutes);
  });

  it.each([0, -5, undefined, null, NaN, Infinity])('bills the 1-minute minimum for %s', (seconds) => {
    expect(billableMinutes(seconds as number)).toBe(1);
  });
});

describe('priceIngest', () => {
  it('prices standard at the standard rate per billable minute', () => {
    const quote = priceIngest(
      [
        { youtubeId: 'a', durationSeconds: 61, alreadyInCollection: false },
        { youtubeId: 'b', durationSeconds: 600, alreadyInCollection: false },
      ],
      'standard',
      RATES
    );
    expect(quote).toEqual({
      billedMinutes: 12,
      priceUsdMicros: 1_200_000,
      lines: [
        { youtubeId: 'a', minutes: 2, usdMicros: 200_000, free: false },
        { youtubeId: 'b', minutes: 10, usdMicros: 1_000_000, free: false },
      ],
    });
  });

  it('prices whisper at the whisper rate', () => {
    const quote = priceIngest([{ youtubeId: 'a', durationSeconds: 600, alreadyInCollection: false }], 'whisper', RATES);
    expect(quote.priceUsdMicros).toBe(2_500_000);
    expect(quote.billedMinutes).toBe(10);
  });

  it('counts a youtubeId repeated within one request once', () => {
    const quote = priceIngest(
      [
        { youtubeId: 'a', durationSeconds: 300, alreadyInCollection: false },
        { youtubeId: 'a', durationSeconds: 300, alreadyInCollection: false },
        { youtubeId: 'b', durationSeconds: 60, alreadyInCollection: false },
      ],
      'standard',
      RATES
    );
    expect(quote.lines.map(l => l.youtubeId)).toEqual(['a', 'b']);
    expect(quote.billedMinutes).toBe(6);
    expect(quote.priceUsdMicros).toBe(600_000);
  });

  it('lists videos already in the collection but charges nothing for them', () => {
    const quote = priceIngest(
      [
        { youtubeId: 'old', durationSeconds: 1200, alreadyInCollection: true },
        { youtubeId: 'new', durationSeconds: 60, alreadyInCollection: false },
      ],
      'standard',
      RATES
    );
    expect(quote.lines[0]).toEqual({ youtubeId: 'old', minutes: 20, usdMicros: 0, free: true });
    expect(quote.billedMinutes).toBe(1);
    expect(quote.priceUsdMicros).toBe(100_000);
  });

  it('bills the minimum for an unknown duration', () => {
    const quote = priceIngest([{ youtubeId: 'a', durationSeconds: undefined, alreadyInCollection: false }], 'standard', RATES);
    expect(quote.billedMinutes).toBe(1);
    expect(quote.priceUsdMicros).toBe(100_000);
  });

  it('returns an empty zero quote for no items', () => {
    expect(priceIngest([], 'standard', RATES)).toEqual({ billedMinutes: 0, priceUsdMicros: 0, lines: [] });
  });

  it('only ever produces integer micros', () => {
    const odd: PricingConfig = { standardUsdPerMinMicros: usdToMicros('0.033333'), whisperUsdPerMinMicros: 1, queryUsdMicros: 1, publicQueryUsdMicros: 1 };
    const quote = priceIngest(
      Array.from({ length: 50 }, (_, i) => ({ youtubeId: `v${i}`, durationSeconds: i * 37 + 1, alreadyInCollection: i % 7 === 0 })),
      'standard',
      odd
    );
    expect(Number.isInteger(quote.priceUsdMicros)).toBe(true);
    quote.lines.forEach(l => expect(Number.isInteger(l.usdMicros)).toBe(true));
  });
});

describe('queryFee', () => {
  it('is the flat query price', () => {
    expect(queryFee(RATES)).toBe(50_000);
  });
});

describe('publicQueryFee and queryFeeFor (TC1 D1)', () => {
  it('a public collection costs the public fee, any other the private fee', () => {
    expect(publicQueryFee(RATES)).toBe(20_000);
    expect(queryFeeFor({ visibility: 'public' }, RATES)).toBe(20_000);
    expect(queryFeeFor({ visibility: 'private' }, RATES)).toBe(50_000);
    expect(queryFeeFor({}, RATES)).toBe(50_000);
    expect(queryFeeFor({ visibility: null }, RATES)).toBe(50_000);
  });
});

describe('the default rate card (Issue #16)', () => {
  const defaults = loadPricingConfig({});

  it('a 40-minute talk quotes $0.40 standard and $1.20 whisper', () => {
    const standard = priceIngest([{ youtubeId: 'talk', durationSeconds: 2400, alreadyInCollection: false }], 'standard', defaults);
    expect(standard).toEqual({ billedMinutes: 40, priceUsdMicros: 400_000, lines: [{ youtubeId: 'talk', minutes: 40, usdMicros: 400_000, free: false }] });
    expect(microsToUsdString(standard.priceUsdMicros)).toBe('0.40');
    const whisper = priceIngest([{ youtubeId: 'talk', durationSeconds: 2400, alreadyInCollection: false }], 'whisper', defaults);
    expect(whisper.priceUsdMicros).toBe(1_200_000);
    expect(microsToUsdString(whisper.priceUsdMicros)).toBe('1.20');
  });

  it.each([0, null, undefined])('a %p-second video bills the 1-minute minimum ($0.01)', (durationSeconds) => {
    expect(priceIngest([{ youtubeId: 'v', durationSeconds, alreadyInCollection: false }], 'standard', defaults).priceUsdMicros).toBe(10_000);
  });

  it('a duplicate is priced once and an already-in-collection line is free', () => {
    const quote = priceIngest([
      { youtubeId: 'a', durationSeconds: 61, alreadyInCollection: false },
      { youtubeId: 'a', durationSeconds: 61, alreadyInCollection: false },
      { youtubeId: 'b', durationSeconds: 600, alreadyInCollection: true },
    ], 'standard', defaults);
    expect(quote.lines).toEqual([
      { youtubeId: 'a', minutes: 2, usdMicros: 20_000, free: false },
      { youtubeId: 'b', minutes: 10, usdMicros: 0, free: true },
    ]);
    expect(quote.priceUsdMicros).toBe(20_000);
  });

  it('every query costs $0.02', () => {
    expect(queryFee(defaults)).toBe(20_000);
    expect(queryFeeFor({ visibility: 'private' }, defaults)).toBe(20_000);
    expect(queryFeeFor({ visibility: 'public' }, defaults)).toBe(20_000);
  });

  it('env overrides still win', () => {
    const env = loadPricingConfig({ PRICE_INGEST_STANDARD_USD_PER_MIN: '0.10', PRICE_QUERY_USD: '0.05' });
    expect(priceIngest([{ youtubeId: 'talk', durationSeconds: 2400, alreadyInCollection: false }], 'standard', env).priceUsdMicros).toBe(4_000_000);
    expect(queryFee(env)).toBe(50_000);
  });
});

describe('loadPricingConfig', () => {
  it('defaults to the owner rate card of 2026-10-21 (Issue #16): $0.01/min standard, $0.03/min whisper, $0.02 per query, public or not', () => {
    expect(loadPricingConfig({})).toEqual({
      standardUsdPerMinMicros: 10_000,
      whisperUsdPerMinMicros: 30_000,
      queryUsdMicros: 20_000,
      publicQueryUsdMicros: 20_000,
    });
    expect(DEFAULT_PRICING).toEqual(loadPricingConfig({}));
  });

  it('treats blank env values as unset', () => {
    expect(loadPricingConfig({ PRICE_QUERY_USD: '  ' }).queryUsdMicros).toBe(20_000);
    expect(loadPricingConfig({ PRICE_PUBLIC_QUERY_USD: '  ' }).publicQueryUsdMicros).toBe(20_000);
  });

  it('parses env strings into micros without float error', () => {
    expect(
      loadPricingConfig({
        PRICE_INGEST_STANDARD_USD_PER_MIN: '0.07',
        PRICE_INGEST_WHISPER_USD_PER_MIN: '1.5',
        PRICE_QUERY_USD: '0.000001',
        PRICE_PUBLIC_QUERY_USD: '0.015',
      })
    ).toEqual({ standardUsdPerMinMicros: 70_000, whisperUsdPerMinMicros: 1_500_000, queryUsdMicros: 1, publicQueryUsdMicros: 15_000 });
    // 0.1 + 0.2 style traps: digit parsing, not parseFloat * 1e6.
    expect(usdToMicros('0.29')).toBe(290_000);
    expect(usdToMicros('1.005')).toBe(1_005_000);
    expect(usdToMicros('3')).toBe(3_000_000);
  });

  it.each(['abc', '-0.10', '0.1234567', '1e-3', '$0.10', '0,10'])('refuses a malformed price %p instead of billing a default', (bad) => {
    expect(() => loadPricingConfig({ PRICE_INGEST_STANDARD_USD_PER_MIN: bad })).toThrow(/PRICE_INGEST_STANDARD_USD_PER_MIN/);
  });

  it.each(['abc', '-0.02', '0.0200001', '$0.02'])('refuses a malformed public price %p like PRICE_QUERY_USD', (bad) => {
    expect(() => loadPricingConfig({ PRICE_PUBLIC_QUERY_USD: bad })).toThrow(/PRICE_PUBLIC_QUERY_USD/);
  });
});
