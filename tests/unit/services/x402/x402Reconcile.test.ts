import { describe, it, expect, jest, beforeEach } from '@jest/globals';

/** T3-P3 (R8): reconciliation of an unknown payment — dry run by default, credit once, never a job. */

type Row = Record<string, unknown>;
let row: Row | null;
const mockCredit = jest.fn<(...a: unknown[]) => Promise<unknown>>();
const mockReconciled = jest.fn<(...a: unknown[]) => Promise<boolean>>();
const mockCredited = jest.fn<(...a: unknown[]) => Promise<boolean>>();
const TX = { id: 'tx' };
jest.mock('../../../../src/db/models/X402Payment', () => ({ __esModule: true, default: { findByPk: async () => row } }));
jest.mock('../../../../src/config/db', () => ({ __esModule: true, default: { transaction: (cb: (t: unknown) => unknown) => Promise.resolve(cb(TX)) } }));
jest.mock('../../../../src/services/billing/tokenTrackingService', () => ({ __esModule: true, tokenTrackingService: { creditUsd: (...a: unknown[]) => mockCredit(...a) } }));
jest.mock('../../../../src/services/x402/x402Ledger', () => ({
  __esModule: true,
  x402Ledger: { markReconciledSettled: (...a: unknown[]) => mockReconciled(...a), markCredited: (...a: unknown[]) => mockCredited(...a) },
}));

import { reconcileCredit } from '../../../../src/services/x402/x402Reconcile';

const HASH = `0x${'cd'.repeat(32)}`;
beforeEach(() => {
  jest.clearAllMocks();
  row = { id: 'pay-1', status: 'unknown', network: 'eip155:8453', payerAddress: '0xabc', payTo: '0xdef', amountAtomic: '316000', nonce: '0x4e', txHash: HASH, resource: 'https://x/v1/transcribe', payerUserId: 'payer-1' };
  mockCredit.mockImplementation(async () => ({ tokens: 1000, alreadyCredited: false }));
  mockReconciled.mockImplementation(async () => true);
  mockCredited.mockImplementation(async () => true);
});

describe('reconcileCredit', () => {
  it('dry run (default): prints the facts, writes nothing', async () => {
    const r = await reconcileCredit({ paymentId: 'pay-1', txHash: HASH, apply: false });
    expect(r).toMatchObject({ ok: true, applied: false });
    expect(r.lines.join('\n')).toContain('DRY RUN');
    expect(mockReconciled).not.toHaveBeenCalled();
    expect(mockCredit).not.toHaveBeenCalled();
  });

  it('--apply: unknown -> settled, creditUsd once with the amount, -> credited, in one transaction; no job', async () => {
    const r = await reconcileCredit({ paymentId: 'pay-1', txHash: HASH, apply: true });
    expect(r).toMatchObject({ ok: true, applied: true });
    expect(mockReconciled).toHaveBeenCalledWith('pay-1', HASH, TX);
    expect(mockCredit).toHaveBeenCalledTimes(1);
    expect(mockCredit).toHaveBeenCalledWith('payer-1', 316000, 'x402-reconcile:pay-1', 'pay-1', TX);
    expect(mockCredited).toHaveBeenCalledWith('pay-1', TX, null, 'reconciled by hand');
  });

  it('a row with no recorded tx accepts the operator\'s hash', async () => {
    row!.txHash = null;
    expect((await reconcileCredit({ paymentId: 'pay-1', txHash: HASH, apply: true })).ok).toBe(true);
  });

  it.each([
    ['a settled row', () => { row!.status = 'settled'; }],
    ['a credited row', () => { row!.status = 'credited'; }],
    ['a failed row', () => { row!.status = 'failed'; }],
    ['a verified row', () => { row!.status = 'verified'; }],
    ['a missing row', () => { row = null; }],
    ['a different hash than the facilitator reported', () => { row!.txHash = `0x${'ee'.repeat(32)}`; }],
    ['an unusable amount', () => { row!.amountAtomic = '0'; }],
  ])('refuses %s, writing nothing', async (_label, arrange) => {
    arrange();
    const r = await reconcileCredit({ paymentId: 'pay-1', txHash: HASH, apply: true });
    expect(r).toMatchObject({ ok: false, applied: false });
    expect(r.lines.at(-1)).toMatch(/^REFUSED/);
    expect(mockReconciled).not.toHaveBeenCalled();
    expect(mockCredit).not.toHaveBeenCalled();
  });

  it.each([['0x1'], [`0x${'a'.repeat(65)}`], ['not-a-hash']])('refuses --tx %p', async (tx) => {
    expect((await reconcileCredit({ paymentId: 'pay-1', txHash: tx, apply: true })).ok).toBe(false);
    expect(mockCredit).not.toHaveBeenCalled();
  });

  it('a lost transition aborts the transaction (the payment left unknown meanwhile)', async () => {
    mockReconciled.mockImplementation(async () => false);
    await expect(reconcileCredit({ paymentId: 'pay-1', txHash: HASH, apply: true })).rejects.toThrow(/left the unknown state/);
    expect(mockCredit).not.toHaveBeenCalled();
  });
});
