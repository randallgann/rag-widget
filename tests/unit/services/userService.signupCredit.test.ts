import { describe, it, expect, jest, beforeEach } from '@jest/globals';

/**
 * Issue #34 D4: a new account starts with $5, granted once at creation. A returning user gets
 * nothing (existing users were topped up by migration 020's R1), and a failed credit never fails
 * the sign-in.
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
  mockGrant.mockResolvedValue({ usdMicros: 5_000_000, alreadyCredited: false });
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

  it('a returning user is NOT granted again', async () => {
    mockFindOrCreate.mockResolvedValue([userRow('u-old'), false]);

    await userService.findOrCreateUser('auth0|old', 'o@example.com', 'Old');

    expect(mockGrant).not.toHaveBeenCalled();
  });

  it('a failed credit is logged and the sign-in still succeeds', async () => {
    const row = userRow('u-new');
    mockFindOrCreate.mockResolvedValue([row, true]);
    mockGrant.mockRejectedValue(new Error('db busy'));

    await expect(userService.findOrCreateUser('auth0|new', 'n@example.com', 'New')).resolves.toBe(row);
    expect(mockLogger.error).toHaveBeenCalledWith(expect.stringContaining('Signup credit failed for new user u-new'));
  });
});
