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

import { keccak256, toBytes, pad } from 'viem';
import { viemChainReader } from '../../../../src/services/x402/x402Reconcile';

const ASSET = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
const PAYER = '0x1111111111111111111111111111111111111111';
const NONCE = `0x${'4e'.repeat(32)}`;
const TX = `0x${'cd'.repeat(32)}`;
const usedLog = (o: Partial<{ address: string; topics: string[] }> = {}) => ({
  address: ASSET,
  topics: [keccak256(toBytes('AuthorizationUsed(address,bytes32)')), pad(PAYER as `0x${string}`, { size: 32 }), NONCE],
  ...o,
});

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

  it('a successful receipt carrying AuthorizationUsed(payer, nonce) from the USDC contract matches', async () => {
    mockReceipt.mockImplementation(async () => ({ status: 'success', logs: [{ address: '0xother', topics: [] }, usedLog()] }));
    expect(await viemChainReader().transactionUsedAuthorization('eip155:8453', ASSET, TX, PAYER, NONCE)).toBe(true);
  });

  it.each([
    ['a reverted transaction', { status: 'reverted', logs: [usedLog()] }],
    ['the log from another contract', { status: 'success', logs: [usedLog({ address: '0x0000000000000000000000000000000000000001' })] }],
    ['another authorizer', { status: 'success', logs: [usedLog({ topics: [usedLog().topics[0], pad('0x2222222222222222222222222222222222222222', { size: 32 }), NONCE] })] }],
    ['another nonce', { status: 'success', logs: [usedLog({ topics: [usedLog().topics[0], usedLog().topics[1], `0x${'99'.repeat(32)}`] })] }],
    ['another event', { status: 'success', logs: [usedLog({ topics: [keccak256(toBytes('Transfer(address,address,uint256)')), usedLog().topics[1], NONCE] })] }],
  ])('does not match %s', async (_label, receipt) => {
    mockReceipt.mockImplementation(async () => receipt);
    expect(await viemChainReader().transactionUsedAuthorization('eip155:8453', ASSET, TX, PAYER, NONCE)).toBe(false);
  });

  it('an unsupported network is an error (reconcile turns it into a refusal)', async () => {
    await expect(viemChainReader().authorizationUsed('eip155:1', ASSET, PAYER, NONCE)).rejects.toThrow(/unsupported network/);
  });
});
