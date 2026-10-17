import { describe, it, expect, jest, beforeEach } from '@jest/globals';

/**
 * T3-P3 (R8, R16): reconciliation of an unknown or a stale verified payment. The chain is an
 * injected reader (no RPC in tests). Dry run by default; credit at most once; never a job.
 */

type Row = Record<string, unknown>;
let row: Row | null;
const mockCredit = jest.fn<(...a: unknown[]) => Promise<unknown>>();
const mockReconciled = jest.fn<(...a: unknown[]) => Promise<boolean>>();
const mockCredited = jest.fn<(...a: unknown[]) => Promise<boolean>>();
const mockFailed = jest.fn<(...a: unknown[]) => Promise<boolean>>();
const mockUnknown = jest.fn<(...a: unknown[]) => Promise<boolean>>();
const TX = { id: 'tx' };
jest.mock('../../../../src/db/models/X402Payment', () => ({ __esModule: true, default: { findByPk: async () => row } }));
jest.mock('../../../../src/config/db', () => ({ __esModule: true, default: { transaction: (cb: (t: unknown) => unknown) => Promise.resolve(cb(TX)) } }));
jest.mock('../../../../src/services/billing/tokenTrackingService', () => ({ __esModule: true, tokenTrackingService: { creditUsd: (...a: unknown[]) => mockCredit(...a) } }));
jest.mock('../../../../src/services/x402/x402Ledger', () => ({
  __esModule: true,
  x402Ledger: {
    markReconciledSettled: (...a: unknown[]) => mockReconciled(...a),
    markCredited: (...a: unknown[]) => mockCredited(...a),
    markFailed: (...a: unknown[]) => mockFailed(...a),
    markUnknown: (...a: unknown[]) => mockUnknown(...a),
  },
}));

import { reconcileCredit, ChainReader, RECONCILE_SKEW_SECONDS } from '../../../../src/services/x402/x402Reconcile';

const HASH = `0x${'cd'.repeat(32)}`;
const PAYER = '0x1111111111111111111111111111111111111111';
const NONCE = `0x${'4e'.repeat(32)}`;
const ASSET = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
const CLAIMED = new Date('2026-10-17T20:00:00.000Z');
const VALID_BEFORE = Math.floor(CLAIMED.getTime() / 1000) + 120;
const afterWindow = new Date((VALID_BEFORE + RECONCILE_SKEW_SECONDS + 1) * 1000);
const inWindow = new Date((VALID_BEFORE - 10) * 1000);

let used: boolean | Error;
let receiptMatches: boolean | Error;
const chainCalls: string[] = [];
const chain: ChainReader = {
  async authorizationUsed(network, asset, authorizer, nonce) {
    chainCalls.push(`state ${network} ${asset} ${authorizer} ${nonce}`);
    if (used instanceof Error) throw used;
    return used;
  },
  async transactionUsedAuthorization(network, asset, txHash, authorizer, nonce, payTo, amountAtomic) {
    chainCalls.push(`receipt ${txHash} ${authorizer} ${nonce} ${payTo} ${amountAtomic}`);
    if (receiptMatches instanceof Error) throw receiptMatches;
    return receiptMatches;
  },
};

const writes = () => mockReconciled.mock.calls.length + mockCredit.mock.calls.length + mockCredited.mock.calls.length + mockFailed.mock.calls.length + mockUnknown.mock.calls.length;

beforeEach(() => {
  jest.clearAllMocks();
  chainCalls.length = 0;
  used = true;
  receiptMatches = true;
  row = {
    id: 'pay-1', status: 'unknown', network: 'eip155:8453', asset: ASSET, payerAddress: PAYER, payTo: '0xdef',
    amountAtomic: '316000', nonce: NONCE, txHash: HASH, resource: 'https://x/v1/transcribe', payerUserId: 'payer-1',
    createdAt: CLAIMED, rawRequirements: { maxTimeoutSeconds: 120, authorization_window: { valid_after: '0', valid_before: String(VALID_BEFORE) } },
  };
  mockCredit.mockImplementation(async () => ({ tokens: 1000, alreadyCredited: false }));
  mockReconciled.mockImplementation(async () => true);
  mockCredited.mockImplementation(async () => true);
  mockFailed.mockImplementation(async () => true);
  mockUnknown.mockImplementation(async () => true);
});

describe('used authorization -> credit once', () => {
  it.each([['unknown', inWindow], ['unknown', afterWindow], ['verified', afterWindow]])(
    '%s row: dry run checks the chain and the tx, writes nothing', async (status, now) => {
      row!.status = status;
      const r = await reconcileCredit({ paymentId: 'pay-1', txHash: HASH, apply: false, now }, chain);
      expect(r).toMatchObject({ ok: true, applied: false, outcome: 'credit' });
      // the receipt check is bound to this payment's pay_to and amount (ruling 19c)
      expect(chainCalls).toEqual([`state eip155:8453 ${ASSET} ${PAYER} ${NONCE}`, `receipt ${HASH} ${PAYER} ${NONCE} 0xdef 316000`]);
      expect(writes()).toBe(0);
    }
  );

  it.each([['unknown'], ['verified']])('%s row --apply: -> settled (from that state) -> credited, creditUsd once, one transaction', async (status) => {
    row!.status = status;
    const r = await reconcileCredit({ paymentId: 'pay-1', txHash: HASH, apply: true, now: afterWindow }, chain);
    expect(r).toMatchObject({ ok: true, applied: true, outcome: 'credit' });
    expect(mockReconciled).toHaveBeenCalledWith('pay-1', HASH, TX, status);
    expect(mockCredit).toHaveBeenCalledTimes(1);
    expect(mockCredit).toHaveBeenCalledWith('payer-1', 316000, 'x402-reconcile:pay-1', 'pay-1', TX);
    expect(mockCredited).toHaveBeenCalledWith('pay-1', TX, null, 'reconciled by hand');
    expect(mockFailed).not.toHaveBeenCalled();
  });

  it('a second apply after success is refused (status credited), crediting nothing', async () => {
    await reconcileCredit({ paymentId: 'pay-1', txHash: HASH, apply: true, now: afterWindow }, chain);
    row!.status = 'credited';
    mockCredit.mockClear();
    const again = await reconcileCredit({ paymentId: 'pay-1', txHash: HASH, apply: true, now: afterWindow }, chain);
    expect(again.ok).toBe(false);
    expect(mockCredit).not.toHaveBeenCalled();
  });

  it('a stale verified row with no recorded tx accepts a --tx whose receipt carries the authorization', async () => {
    Object.assign(row!, { status: 'verified', txHash: null });
    expect((await reconcileCredit({ paymentId: 'pay-1', txHash: HASH, apply: true, now: afterWindow }, chain)).applied).toBe(true);
  });

  it.each([
    ['no --tx', undefined, true, /pass --tx/],
    ['a --tx whose receipt does not carry the authorization', HASH, false, /nonce used elsewhere/],
    ['a receipt read failure', HASH, new Error('rpc'), /could not read the transaction receipt/],
  ] as [string, string | undefined, boolean | Error, RegExp][])('refuses %s, writing nothing', async (_label, tx, receipt, why) => {
    row!.txHash = null;
    receiptMatches = receipt;
    const r = await reconcileCredit({ paymentId: 'pay-1', txHash: tx, apply: true, now: afterWindow }, chain);
    expect(r.ok).toBe(false);
    expect(r.lines.at(-1)).toMatch(why);
    expect(writes()).toBe(0);
  });

  it('refuses a --tx different from the hash the facilitator reported', async () => {
    const r = await reconcileCredit({ paymentId: 'pay-1', txHash: `0x${'ee'.repeat(32)}`, apply: true, now: afterWindow }, chain);
    expect(r.ok).toBe(false);
    expect(writes()).toBe(0);
  });
});

describe('used, but the receipt does not bind the nonce to THIS payment (ruling 19c)', () => {
  beforeEach(() => { receiptMatches = false; });

  it.each([['unknown'], ['verified']])('%s row, dry run: refused "nonce used elsewhere", nothing written', async (status) => {
    row!.status = status;
    row!.txHash = null;
    const r = await reconcileCredit({ paymentId: 'pay-1', txHash: HASH, apply: false, now: afterWindow }, chain);
    expect(r).toMatchObject({ ok: false, applied: false, outcome: 'unbound' });
    expect(r.lines.join('\n')).toMatch(/nonce used elsewhere/);
    expect(writes()).toBe(0);
  });

  it('a stale verified row --apply: -> unknown with "nonce used elsewhere", never credited', async () => {
    Object.assign(row!, { status: 'verified', txHash: null });
    const r = await reconcileCredit({ paymentId: 'pay-1', txHash: HASH, apply: true, now: afterWindow }, chain);
    expect(r).toMatchObject({ ok: false, applied: true, outcome: 'unbound' });
    expect(mockUnknown).toHaveBeenCalledWith('pay-1', { error: 'nonce used elsewhere' });
    expect(mockCredit).not.toHaveBeenCalled();
    expect(mockReconciled).not.toHaveBeenCalled();
  });

  it('an unknown row --apply: stays unknown, never credited', async () => {
    row!.txHash = null;
    const r = await reconcileCredit({ paymentId: 'pay-1', txHash: HASH, apply: true, now: afterWindow }, chain);
    expect(r).toMatchObject({ ok: false, outcome: 'unbound' });
    expect(writes()).toBe(0);
  });
});

describe('unused authorization', () => {
  beforeEach(() => { used = false; });

  it.each([['unknown'], ['verified']])('%s row past its window: dry run says fail; --apply marks failed (from that state), credits nothing', async (status) => {
    row!.status = status;
    const dry = await reconcileCredit({ paymentId: 'pay-1', apply: false, now: afterWindow }, chain);
    expect(dry).toMatchObject({ ok: true, applied: false, outcome: 'fail' });
    expect(writes()).toBe(0);
    const r = await reconcileCredit({ paymentId: 'pay-1', apply: true, now: afterWindow }, chain);
    expect(r).toMatchObject({ ok: true, applied: true, outcome: 'fail' });
    expect(mockFailed).toHaveBeenCalledWith('pay-1', 'reconciled: authorization unused and expired', undefined, status);
    expect(mockCredit).not.toHaveBeenCalled();
    expect(chainCalls.filter(c => c.startsWith('receipt'))).toHaveLength(0);
  });

  it('an unknown row whose window is still open is refused: it could still settle', async () => {
    const r = await reconcileCredit({ paymentId: 'pay-1', apply: true, now: inWindow }, chain);
    expect(r.ok).toBe(false);
    expect(r.lines.at(-1)).toMatch(/window is still open/);
    expect(writes()).toBe(0);
  });

  it('a lost transition aborts (the row left its state meanwhile)', async () => {
    mockFailed.mockImplementation(async () => false);
    await expect(reconcileCredit({ paymentId: 'pay-1', apply: true, now: afterWindow }, chain)).rejects.toThrow(/left the unknown state/);
  });
});

describe('refusals before the chain is read', () => {
  it('a FRESH verified row (window open) is refused: a live request may still be settling it', async () => {
    row!.status = 'verified';
    const r = await reconcileCredit({ paymentId: 'pay-1', txHash: HASH, apply: true, now: inWindow }, chain);
    expect(r.ok).toBe(false);
    expect(r.lines.at(-1)).toMatch(/window is still open/);
    expect(chainCalls).toHaveLength(0);
  });

  it('without a recorded window, a verified row is stale only after claim + maxTimeoutSeconds + skew', async () => {
    Object.assign(row!, { status: 'verified', rawRequirements: { maxTimeoutSeconds: 120 } });
    const justBefore = new Date(CLAIMED.getTime() + (120 + RECONCILE_SKEW_SECONDS - 5) * 1000);
    expect((await reconcileCredit({ paymentId: 'pay-1', txHash: HASH, apply: false, now: justBefore }, chain)).ok).toBe(false);
    const justAfter = new Date(CLAIMED.getTime() + (120 + RECONCILE_SKEW_SECONDS + 5) * 1000);
    expect((await reconcileCredit({ paymentId: 'pay-1', txHash: HASH, apply: false, now: justAfter }, chain)).ok).toBe(true);
  });

  it.each([
    ['settled'], ['credited'], ['failed'],
  ])('a %s row', async (status) => {
    row!.status = status;
    const r = await reconcileCredit({ paymentId: 'pay-1', txHash: HASH, apply: true, now: afterWindow }, chain);
    expect(r.ok).toBe(false);
    expect(chainCalls).toHaveLength(0);
    expect(writes()).toBe(0);
  });

  it.each([
    ['a missing row', () => { row = null; }],
    ['a malformed payer', () => { row!.payerAddress = '0xabc'; }],
    ['a malformed nonce', () => { row!.nonce = '0x4e'; }],
    ['an unusable amount', () => { row!.amountAtomic = '0'; }],
  ])('%s', async (_label, arrange) => {
    arrange();
    const r = await reconcileCredit({ paymentId: 'pay-1', txHash: HASH, apply: true, now: afterWindow }, chain);
    expect(r.ok).toBe(false);
    expect(writes()).toBe(0);
  });

  it.each([['0x1'], [`0x${'a'.repeat(65)}`], ['not-a-hash']])('a malformed --tx %p', async (tx) => {
    expect((await reconcileCredit({ paymentId: 'pay-1', txHash: tx, apply: true, now: afterWindow }, chain)).ok).toBe(false);
    expect(writes()).toBe(0);
  });

  it('an RPC failure reading authorizationState: refused, nothing written', async () => {
    used = new Error('rpc down');
    const r = await reconcileCredit({ paymentId: 'pay-1', txHash: HASH, apply: true, now: afterWindow }, chain);
    expect(r.ok).toBe(false);
    expect(r.lines.at(-1)).toMatch(/could not read authorizationState/);
    expect(writes()).toBe(0);
  });
});
