import { describe, it, expect, jest, beforeEach } from '@jest/globals';

const mockFindOrCreate = jest.fn();
jest.mock('../../../../src/db/models/User', () => ({
  __esModule: true,
  default: { findOrCreate: (...a: unknown[]) => mockFindOrCreate(...a) },
}));
jest.mock('../../../../src/config/logger', () => ({
  __esModule: true,
  logger: { info: jest.fn(), debug: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

import {
  ensurePayerUser, payerKey, payerAuth0Id, payerEmail, InvalidPayerError,
} from '../../../../src/services/x402/payerIdentity';

type Row = Record<string, unknown>;
const CHECKSUMMED = '0x94d3A1b2C3d4E5f60718293a4B5c6D7e8F90f718';
const LOWER = CHECKSUMMED.toLowerCase();

beforeEach(() => {
  jest.clearAllMocks();
  mockFindOrCreate.mockImplementation(async (opts: unknown) => {
    const { defaults } = opts as { defaults: Row };
    return [{ id: 'payer-1', ...defaults }, true];
  });
});

describe('payerIdentity.ensurePayerUser', () => {
  it('creates a shadow user keyed on x402|<network>:<lower-case address> with the payer defaults', async () => {
    const user = await ensurePayerUser('eip155:84532', CHECKSUMMED);

    const [opts] = mockFindOrCreate.mock.calls[0] as [{ where: Row; defaults: Row }];
    expect(opts.where).toEqual({ auth0Id: `x402|eip155:84532:${LOWER}` });
    expect(opts.defaults).toEqual({
      auth0Id: `x402|eip155:84532:${LOWER}`,
      email: `x402+84532.${LOWER}@x402.invalid`,
      name: 'x402 0x94d3…f718',
      role: 'user',
      isActive: true,
      userKind: 'x402_payer',
      // the column default is 10000; a payer has no trial, so 0 is passed explicitly
      trialTokensRemaining: 0,
    });
    expect(user.id).toBe('payer-1');
  });

  it('is idempotent: a checksummed and a lower-case spelling resolve to the same key', async () => {
    await ensurePayerUser('eip155:8453', CHECKSUMMED);
    await ensurePayerUser('eip155:8453', LOWER);
    const wheres = mockFindOrCreate.mock.calls.map(c => (c[0] as { where: Row }).where);
    expect(wheres[0]).toEqual(wheres[1]);
  });

  it('returns the existing payer without creating one', async () => {
    mockFindOrCreate.mockImplementation(async () => [{ id: 'payer-old', userKind: 'x402_payer' }, false]);
    const user = await ensurePayerUser('eip155:8453', LOWER);
    expect(user.id).toBe('payer-old');
  });

  it('refuses an existing row with an x402 identity that is not a payer (hand-edited data)', async () => {
    mockFindOrCreate.mockImplementation(async () => [{ id: 'u-odd', userKind: 'person' }, false]);
    await expect(ensurePayerUser('eip155:8453', LOWER)).rejects.toBeInstanceOf(InvalidPayerError);
  });

  it('keeps one wallet on two networks as two payers with two distinct emails (users.email is UNIQUE)', () => {
    const sepolia = payerKey('eip155:84532', LOWER);
    const mainnet = payerKey('eip155:8453', LOWER);
    expect(payerAuth0Id(sepolia)).not.toBe(payerAuth0Id(mainnet));
    expect(payerEmail(sepolia)).not.toBe(payerEmail(mainnet));
  });

  it.each([
    ['no 0x prefix', '94d3a1b2c3d4e5f60718293a4b5c6d7e8f90f718'],
    ['too short', '0x94d3'],
    ['too long', `${LOWER}00`],
    ['non-hex', '0x94d3a1b2c3d4e5f60718293a4b5c6d7e8f90f71z'],
    ['empty', ''],
  ])('rejects a malformed address (%s) without touching the DB', async (_label, address) => {
    await expect(ensurePayerUser('eip155:8453', address)).rejects.toBeInstanceOf(InvalidPayerError);
    expect(mockFindOrCreate).not.toHaveBeenCalled();
  });

  it.each([['base'], ['eip155:'], ['solana:mainnet'], ['eip155:8453 ']])('rejects network %p', async (network) => {
    await expect(ensurePayerUser(network, LOWER)).rejects.toBeInstanceOf(InvalidPayerError);
    expect(mockFindOrCreate).not.toHaveBeenCalled();
  });
});
