import { describe, it, expect, jest, beforeEach } from '@jest/globals';

/** TC1 §8.3: one collection_query_events row per public query outcome; a write failure never throws. */

const mockWarn = jest.fn();
jest.mock('../../../../src/config/logger', () => ({
  __esModule: true,
  logger: { info: jest.fn(), debug: jest.fn(), warn: (...a: unknown[]) => mockWarn(...a), error: jest.fn() },
}));
jest.mock('../../../../src/config/redis', () => ({ __esModule: true, getRedisClient: () => null }));
const mockCreate = jest.fn<(...a: unknown[]) => Promise<unknown>>();
jest.mock('../../../../src/db/models/CollectionQueryEvent', () => ({ __esModule: true, default: { create: (...a: unknown[]) => mockCreate(...a) } }));

import { recordPublicQueryEvent } from '../../../../src/services/v1/publicQueryEvents';
import { ipHash } from '../../../../src/services/v1/publicAllowance';

beforeEach(() => {
  jest.clearAllMocks();
  mockCreate.mockResolvedValue({});
});

describe('recordPublicQueryEvent', () => {
  it.each([
    ['key', 'free', 0],
    ['key', 'paid', 20_000],
    ['payer', 'paid', 20_000],
    ['key', 'uncharged', 0],
    ['anon', 'failed', 0],
  ] as ['key' | 'payer' | 'anon', 'free' | 'paid' | 'uncharged' | 'failed', number][])('%s / %s: one row, the IP stored only as its sha256 hex', async (callerKind, outcome, fee) => {
    await recordPublicQueryEvent({
      collectionId: 'col-pub', callerKind, userId: callerKind === 'anon' ? null : 'u1', apiKeyId: callerKind === 'key' ? 'key-1' : null,
      payerAddress: callerKind === 'payer' ? '0xabc' : null, ip: '203.0.113.7', outcome, feeUsdMicros: fee,
      x402PaymentId: callerKind === 'payer' ? 'pay-1' : null,
    });
    expect(mockCreate).toHaveBeenCalledTimes(1);
    expect(mockCreate).toHaveBeenCalledWith({
      collectionId: 'col-pub', callerKind, userId: callerKind === 'anon' ? null : 'u1', apiKeyId: callerKind === 'key' ? 'key-1' : null,
      payerAddress: callerKind === 'payer' ? '0xabc' : null, ipHash: ipHash('203.0.113.7'), outcome, feeUsdMicros: fee,
      x402PaymentId: callerKind === 'payer' ? 'pay-1' : null,
    }, { fields: ['collectionId', 'callerKind', 'userId', 'apiKeyId', 'payerAddress', 'ipHash', 'outcome', 'feeUsdMicros', 'x402PaymentId'] });
    expect(JSON.stringify(mockCreate.mock.calls[0])).not.toContain('203.0.113.7');
  });

  it('no IP: ip_hash null; missing optional fields are null, fee 0', async () => {
    await recordPublicQueryEvent({ collectionId: 'col-pub', callerKind: 'key', outcome: 'free' });
    expect(mockCreate).toHaveBeenCalledWith({
      collectionId: 'col-pub', callerKind: 'key', userId: null, apiKeyId: null, payerAddress: null, ipHash: null,
      outcome: 'free', feeUsdMicros: 0, x402PaymentId: null,
    }, { fields: ['collectionId', 'callerKind', 'userId', 'apiKeyId', 'payerAddress', 'ipHash', 'outcome', 'feeUsdMicros', 'x402PaymentId'] });
  });

  it('#51: a /v1 row never names source (the database default applies, with or without 022); a web row does', async () => {
    await recordPublicQueryEvent({ collectionId: 'col-pub', callerKind: 'anon', outcome: 'free' });
    expect(mockCreate.mock.calls[0][0]).not.toHaveProperty('source');
    expect((mockCreate.mock.calls[0][1] as { fields: string[] }).fields).not.toContain('source');

    await recordPublicQueryEvent({ collectionId: 'col-pub', callerKind: 'anon', ip: '203.0.113.7', outcome: 'refused', source: 'web' });
    expect(mockCreate.mock.calls[1][0]).toMatchObject({ outcome: 'refused', source: 'web', ipHash: ipHash('203.0.113.7') });
    expect((mockCreate.mock.calls[1][1] as { fields: string[] }).fields).toContain('source');
  });

  it('an insert failure is logged and swallowed', async () => {
    mockCreate.mockRejectedValue(new Error('relation "collection_query_events" does not exist'));
    await expect(recordPublicQueryEvent({ collectionId: 'col-pub', callerKind: 'anon', outcome: 'free' })).resolves.toBeUndefined();
    expect(mockWarn).toHaveBeenCalledWith(expect.stringContaining('not recorded (free)'));
  });
});
