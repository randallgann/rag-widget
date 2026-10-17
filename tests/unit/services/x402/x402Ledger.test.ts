import { describe, it, expect, jest, beforeEach } from '@jest/globals';

/** T3-P2: every ledger transition is one conditional UPDATE that reports whether it won. */

const mockUpdate = jest.fn<(patch: Record<string, unknown>, opts: Record<string, unknown>) => Promise<[number]>>();
const mockCreate = jest.fn<(row: Record<string, unknown>, opts: Record<string, unknown>) => Promise<unknown>>();
const mockFindOne = jest.fn<(opts: Record<string, unknown>) => Promise<unknown>>();
jest.mock('../../../../src/db/models/X402Payment', () => ({
  __esModule: true,
  default: {
    update: (p: Record<string, unknown>, o: Record<string, unknown>) => mockUpdate(p, o),
    create: (r: Record<string, unknown>, o: Record<string, unknown>) => mockCreate(r, o),
    findOne: (o: Record<string, unknown>) => mockFindOne(o),
  },
}));

import { x402Ledger } from '../../../../src/services/x402/x402Ledger';

const TX = { id: 'tx' } as never;
const HASH = `0x${'cd'.repeat(32)}`;

beforeEach(() => {
  jest.clearAllMocks();
  mockUpdate.mockImplementation(async () => [1]);
  mockCreate.mockImplementation(async (row) => ({ id: 'pay-1', ...row }));
});

describe('x402Ledger', () => {
  it('recordVerified inserts a verified row, lower-casing the nonce and payer', async () => {
    await x402Ledger.recordVerified({
      payerUserId: 'u1', network: 'eip155:84532', payerAddress: '0xABCDEF0000000000000000000000000000000001',
      asset: '0x036CbD53842c5426634e7929541eC2318f3dCF7e', amountAtomic: '316000', payTo: '0x000000000000000000000000000000000000aa11',
      resource: 'https://llmexpert.test/v1/transcribe', quoteId: 'qt_1', nonce: `0x${'AB'.repeat(32)}`, rawRequirements: { scheme: 'exact' },
    }, TX);
    expect(mockCreate).toHaveBeenCalledWith(expect.objectContaining({
      status: 'verified', nonce: `0x${'ab'.repeat(32)}`, payerAddress: '0xabcdef0000000000000000000000000000000001', amountAtomic: '316000', quoteId: 'qt_1',
    }), { transaction: TX });
  });

  it('findByNonce looks up (network, lower-cased nonce)', async () => {
    await x402Ledger.findByNonce('eip155:8453', `0x${'AB'.repeat(32)}`);
    expect(mockFindOne).toHaveBeenCalledWith({ where: { network: 'eip155:8453', nonce: `0x${'ab'.repeat(32)}` }, transaction: undefined });
  });

  it.each([
    ['markSettled', () => x402Ledger.markSettled('pay-1', HASH, TX), 'verified', { status: 'settled', txHash: HASH }],
    ['markFailed', () => x402Ledger.markFailed('pay-1', 'refused', TX), 'verified', { status: 'failed', error: 'refused' }],
    ['markUnknown', () => x402Ledger.markUnknown('pay-1', { txHash: HASH, error: 'pending' }, TX), 'verified', { status: 'unknown', txHash: HASH, error: 'pending' }],
    ['markUnknown without a hash', () => x402Ledger.markUnknown('pay-1', { error: 'timeout' }, TX), 'verified', { status: 'unknown', txHash: null }],
    ['markCredited', () => x402Ledger.markCredited('pay-1', TX, 'job-1'), 'settled', { status: 'credited', ingestJobId: 'job-1' }],
    ['markCredited with the error', () => x402Ledger.markCredited('pay-1', TX, null, 'request failed after settle'), 'settled', { status: 'credited', error: 'request failed after settle' }],
    ['linkJob (status stays settled)', () => x402Ledger.linkJob('pay-1', 'job-1', TX), 'settled', { ingestJobId: 'job-1' }],
    ['markReconciledSettled', () => x402Ledger.markReconciledSettled('pay-1', HASH, TX), 'unknown', { status: 'settled', txHash: HASH }],
  ] as [string, () => Promise<boolean>, string, Record<string, unknown>][])('%s: UPDATE ... WHERE status = %s; wins on 1 row, loses on 0', async (_label, call, from, patch) => {
    expect(await call()).toBe(true);
    const [sent, opts] = mockUpdate.mock.calls[0];
    expect(sent).toMatchObject(patch);
    expect(opts).toEqual({ where: { id: 'pay-1', status: from }, transaction: TX });

    mockUpdate.mockImplementation(async () => [0]);
    expect(await call()).toBe(false);
  });

  it('markSettled stamps settled_at', async () => {
    await x402Ledger.markSettled('pay-1', HASH);
    expect(mockUpdate.mock.calls[0][0].settledAt).toBeInstanceOf(Date);
  });

  it('markCredited without a job leaves ingest_job_id alone', async () => {
    await x402Ledger.markCredited('pay-1');
    expect(mockUpdate.mock.calls[0][0]).toEqual({ status: 'credited' });
  });
});
