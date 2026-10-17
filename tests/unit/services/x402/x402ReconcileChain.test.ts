import { describe, it, expect, jest, beforeEach } from '@jest/globals';

/** T3-P3 (R16): the viem chain reader's calls and AuthorizationUsed log matching, with only the RPC client mocked. */

const mockReadContract = jest.fn<(...a: unknown[]) => Promise<unknown>>();
const mockReceipt = jest.fn<(...a: unknown[]) => Promise<unknown>>();
const mockTransport = jest.fn();
jest.mock('viem', () => {
  const actual = jest.requireActual('viem') as Record<string, unknown>;
  return {
    __esModule: true,
    ...actual,
    http: (...a: unknown[]) => { mockTransport(...a); return {}; },
    createPublicClient: () => ({ readContract: (...a: unknown[]) => mockReadContract(...a), getTransactionReceipt: (...a: unknown[]) => mockReceipt(...a) }),
  };
});
jest.mock('../../../../src/db/models/X402Payment', () => ({ __esModule: true, default: {} }));
jest.mock('../../../../src/config/db', () => ({ __esModule: true, default: {} }));
jest.mock('../../../../src/services/billing/tokenTrackingService', () => ({ __esModule: true, tokenTrackingService: {} }));

import { keccak256, toBytes, pad, toHex } from 'viem';
import { viemChainReader } from '../../../../src/services/x402/x402Reconcile';

const ASSET = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
const PAYER = '0x1111111111111111111111111111111111111111';
const NONCE = `0x${'4e'.repeat(32)}`;
const TX = `0x${'cd'.repeat(32)}`;
const PAY_TO = '0xE83376A42D248166Df738112D922fb4f9a656B30';
const AMOUNT = '316000';
const word = (a: string) => pad(a.toLowerCase() as `0x${string}`, { size: 32 });
const usedLog = (o: Partial<{ address: string; topics: string[] }> = {}) => ({
  address: ASSET,
  topics: [keccak256(toBytes('AuthorizationUsed(address,bytes32)')), word(PAYER), NONCE],
  data: '0x',
  ...o,
});
const transferLog = (o: Partial<{ address: string; from: string; to: string; value: string }> = {}) => ({
  address: o.address ?? ASSET,
  topics: [keccak256(toBytes('Transfer(address,address,uint256)')), word(o.from ?? PAYER), word(o.to ?? PAY_TO)],
  data: pad(toHex(BigInt(o.value ?? AMOUNT)), { size: 32 }),
});
const check = () => viemChainReader().transactionUsedAuthorization('eip155:8453', ASSET, TX, PAYER, NONCE, PAY_TO, AMOUNT);

beforeEach(() => { jest.clearAllMocks(); delete process.env.X402_RPC_URL; });

describe('viemChainReader', () => {
  it('authorizationUsed reads USDC authorizationState(payer, nonce) over the network RPC', async () => {
    mockReadContract.mockImplementation(async () => true);
    expect(await viemChainReader().authorizationUsed('eip155:8453', ASSET, PAYER, NONCE)).toBe(true);
    expect(mockReadContract).toHaveBeenCalledWith(expect.objectContaining({ address: ASSET, functionName: 'authorizationState', args: [PAYER, NONCE] }));
    expect(mockTransport.mock.calls[0][0]).toBe('https://mainnet.base.org');
    process.env.X402_RPC_URL = 'https://rpc.example/base';
    await viemChainReader().authorizationUsed('eip155:84532', ASSET, PAYER, NONCE);
    expect(mockTransport.mock.calls[1][0]).toBe('https://rpc.example/base');
  });

  it('a successful receipt with AuthorizationUsed(payer, nonce) AND Transfer(payer -> pay_to, amount) from USDC matches', async () => {
    mockReceipt.mockImplementation(async () => ({ status: 'success', logs: [{ address: '0xother', topics: [], data: '0x' }, usedLog(), transferLog()] }));
    expect(await check()).toBe(true);
  });

  it.each([
    ['no Transfer at all (AuthorizationUsed alone)', [usedLog()]],
    ['a Transfer to another recipient (the nonce paid someone else)', [usedLog(), transferLog({ to: '0x2222222222222222222222222222222222222222' })]],
    ['a Transfer of another amount', [usedLog(), transferLog({ value: '1' })]],
    ['a Transfer from someone else', [usedLog(), transferLog({ from: '0x3333333333333333333333333333333333333333' })]],
    ['a Transfer emitted by another contract', [usedLog(), transferLog({ address: '0x0000000000000000000000000000000000000001' })]],
    ['the Transfer without the AuthorizationUsed', [transferLog()]],
  ])('does not bind (ruling 19c): %s', async (_label, logs) => {
    mockReceipt.mockImplementation(async () => ({ status: 'success', logs }));
    expect(await check()).toBe(false);
  });

  it('without payTo and the amount there is nothing to bind to: false, and no RPC call', async () => {
    mockReceipt.mockImplementation(async () => ({ status: 'success', logs: [usedLog(), transferLog()] }));
    expect(await viemChainReader().transactionUsedAuthorization('eip155:8453', ASSET, TX, PAYER, NONCE)).toBe(false);
    expect(mockReceipt).not.toHaveBeenCalled();
  });

  it.each([
    ['a reverted transaction', { status: 'reverted', logs: [usedLog()] }],
    ['the log from another contract', { status: 'success', logs: [usedLog({ address: '0x0000000000000000000000000000000000000001' })] }],
    ['another authorizer', { status: 'success', logs: [usedLog({ topics: [usedLog().topics[0], pad('0x2222222222222222222222222222222222222222', { size: 32 }), NONCE] })] }],
    ['another nonce', { status: 'success', logs: [usedLog({ topics: [usedLog().topics[0], usedLog().topics[1], `0x${'99'.repeat(32)}`] })] }],
    ['another event', { status: 'success', logs: [usedLog({ topics: [keccak256(toBytes('Transfer(address,address,uint256)')), usedLog().topics[1], NONCE] })] }],
  ])('does not match %s', async (_label, receipt) => {
    mockReceipt.mockImplementation(async () => ({ ...receipt, logs: [...receipt.logs, transferLog()] }));
    expect(await check()).toBe(false);
  });

  it('an unsupported network is an error (reconcile turns it into a refusal)', async () => {
    await expect(viemChainReader().authorizationUsed('eip155:1', ASSET, PAYER, NONCE)).rejects.toThrow(/unsupported network/);
  });
});
