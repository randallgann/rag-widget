import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { ReconcileInput, ReconcileResult } from '../../../src/services/x402/x402Reconcile';

/** T3 follow-up (§27): the reconcile CLI compiled into the image. No DB, no RPC. */

const close = jest.fn(async () => undefined);
const reconcileCredit = jest.fn(async (_input: ReconcileInput): Promise<ReconcileResult> => ({ ok: true, applied: true, outcome: 'credit', lines: ['line one', 'APPLIED: credited'] }));

jest.mock('../../../src/config/db', () => ({ __esModule: true, default: { close } }));
jest.mock('../../../src/services/x402/x402Reconcile', () => ({ reconcileCredit }));

import { main, USAGE } from '../../../src/scripts/x402-reconcile-credit';

describe('x402-reconcile-credit CLI', () => {
  let lines: string[];
  beforeEach(() => {
    jest.clearAllMocks();
    lines = [];
    jest.spyOn(console, 'log').mockImplementation((...a: unknown[]) => { lines.push(a.join(' ')); });
  });

  it('without --payment prints the usage, returns 2 and touches neither the database nor the reconciler', async () => {
    expect(await main(['node', 'x'])).toBe(2);
    expect(lines).toEqual([USAGE]);
    expect(USAGE).toContain('dist/scripts/x402-reconcile-credit.js');
    expect(USAGE).toContain('scripts/x402-reconcile-credit.ts');
    expect(reconcileCredit).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
  });

  it('passes --payment, --tx and --apply through, prints every line, closes the database and returns 0 when ok', async () => {
    expect(await main(['node', 'x', '--payment', 'p1', '--tx', '0xab', '--apply'])).toBe(0);
    expect(reconcileCredit).toHaveBeenCalledWith({ paymentId: 'p1', txHash: '0xab', apply: true });
    expect(lines).toEqual(['line one', 'APPLIED: credited']);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('is a dry run without --apply, and returns 1 when the reconciler refuses', async () => {
    reconcileCredit.mockResolvedValueOnce({ ok: false, applied: false, lines: ['REFUSED no tx'] });
    expect(await main(['node', 'x', '--payment', 'p2'])).toBe(1);
    expect(reconcileCredit).toHaveBeenCalledWith({ paymentId: 'p2', txHash: undefined, apply: false });
    expect(lines).toEqual(['REFUSED no tx']);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('a thrown error prints FAILED, still closes the database, and returns 1', async () => {
    reconcileCredit.mockRejectedValueOnce(new Error('rpc down'));
    expect(await main(['node', 'x', '--payment', 'p3'])).toBe(1);
    expect(lines).toEqual(['FAILED rpc down']);
    expect(close).toHaveBeenCalledTimes(1);
  });
});
