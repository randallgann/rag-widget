import { describe, it, expect, jest, beforeEach } from '@jest/globals';

/**
 * Issue #34 D4: an account starts with $5, once. Every sign-in asks grantSignupCredit, which
 * refuses accounts already credited, converted by migration 020, x402 payers and the demo account
 * (tested in tokenTrackingService.test.ts), so a grant that failed at creation is retried on the
 * next sign-in. A failed credit never fails the sign-in.
 */

const mockFindOrCreate = jest.fn<(...a: unknown[]) => Promise<unknown>>();
jest.mock('../../../src/db/models/User', () => ({
  __esModule: true,
  default: { findOrCreate: (...a: unknown[]) => mockFindOrCreate(...a), findOne: jest.fn() },
}));
const mockGrant = jest.fn<(...a: unknown[]) => Promise<unknown>>();
jest.mock('../../../src/services/billing/tokenTrackingService', () => ({
  __esModule: true,
  tokenTrackingService: { grantSignupCredit: (...a: unknown[]) => mockGrant(...a) },
}));
const mockLogger = { info: jest.fn(), debug: jest.fn(), warn: jest.fn(), error: jest.fn() };
jest.mock('../../../src/config/logger', () => ({ __esModule: true, logger: mockLogger }));

import { userService } from '../../../src/services/userService';

function userRow(id: string) {
  return { id, balanceUsdMicros: 0, reload: jest.fn(() => Promise.resolve()), save: jest.fn(() => Promise.resolve()) };
}

beforeEach(() => {
  jest.clearAllMocks();
  mockGrant.mockResolvedValue({ outcome: 'granted', usdMicros: 5_000_000, balanceUsdMicros: 5_000_000 });
});

describe('findOrCreateUser: the $5 signup credit (D4)', () => {
  it('a NEW user is granted the signup credit once, then reloaded', async () => {
    const row = userRow('u-new');
    mockFindOrCreate.mockResolvedValue([row, true]);

    await userService.findOrCreateUser('auth0|new', 'n@example.com', 'New');

    expect(mockGrant).toHaveBeenCalledTimes(1);
    expect(mockGrant).toHaveBeenCalledWith('u-new');
    expect(row.reload).toHaveBeenCalled();
  });

  it('a returning user is asked again; one that already has a marker is not reloaded', async () => {
    const row = userRow('u-old');
    mockFindOrCreate.mockResolvedValue([row, false]);
    mockGrant.mockResolvedValue({ outcome: 'has_marker', usdMicros: 0, balanceUsdMicros: 1_000 });

    await userService.findOrCreateUser('auth0|old', 'o@example.com', 'Old');

    expect(mockGrant).toHaveBeenCalledWith('u-old');
    expect(row.save).toHaveBeenCalled();
    expect(row.reload).not.toHaveBeenCalled();
  });

  it('a failed credit is logged and the sign-in still succeeds', async () => {
    const row = userRow('u-new');
    mockFindOrCreate.mockResolvedValue([row, true]);
    mockGrant.mockRejectedValue(new Error('db busy'));

    await expect(userService.findOrCreateUser('auth0|new', 'n@example.com', 'New')).resolves.toBe(row);
    expect(mockLogger.error).toHaveBeenCalledWith(expect.stringContaining('Signup credit failed for user u-new'));
  });

  // The reviewer's repro (docs/review/issue-34-p1/01-reviewer-signup-repro.test.ts.txt), as written.
  it('retries a failed signup grant on a later sign-in without double granting', async () => {
    const row = userRow('u-retry');
    mockFindOrCreate.mockResolvedValueOnce([row, true]).mockResolvedValueOnce([row, false]);
    mockGrant.mockRejectedValueOnce(new Error('temporary db failure')).mockResolvedValueOnce({ outcome: 'granted', usdMicros: 5_000_000, balanceUsdMicros: 5_000_000 });
    await userService.findOrCreateUser('auth0|retry', 'r@example.com', 'Retry');
    await userService.findOrCreateUser('auth0|retry', 'r@example.com', 'Retry');
    expect(mockGrant).toHaveBeenCalledTimes(2);
    expect(row.reload).toHaveBeenCalledTimes(1);
  });
});
