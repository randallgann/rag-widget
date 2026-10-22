import { it, expect, jest, beforeEach } from '@jest/globals';

/**
 * The reviewer's #34 P3 cap repro (docs/review/issue-34-p3/01-reviewer-cap.test.ts.txt), unchanged.
 * The fixture's other cases are widgetBilling.test.ts's own and live there, updated for R19.
 *
 * Issue #34 D6 / P3-R7: the widget pre-flight. The owner's balance must cover one answer ($0.02)
 * and the widget's spend today (UTC) plus that answer must stay within its cap ($1.00 unless set):
 * exactly at the cap answers, the next is refused. Demo widgets are exempt.
 */

type AsyncFn = (...a: unknown[]) => Promise<unknown>;

const mockUserFindByPk = jest.fn<AsyncFn>();
jest.mock('../../../../src/db/models/User', () => ({ __esModule: true, default: { findByPk: (...a: unknown[]) => mockUserFindByPk(...a) } }));
const mockSum = jest.fn<AsyncFn>();
jest.mock('../../../../src/db/models/TokenTransaction', () => ({ __esModule: true, default: { sum: (...a: unknown[]) => mockSum(...a) } }));
jest.mock('../../../../src/db/models/Widget', () => ({ __esModule: true, default: {} }));
jest.mock('../../../../src/config/logger', () => ({ __esModule: true, logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));
const mockChargeFee = jest.fn<AsyncFn>();
jest.mock('../../../../src/services/billing/tokenTrackingService', () => ({ __esModule: true, tokenTrackingService: { chargeFee: (...a: unknown[]) => mockChargeFee(...a) } }));

import {
  chargeWidgetAnswer,
  widgetPreflight,
} from '../../../../src/services/billing/widgetBilling';

const OWNER = 'owner-1';
const widget = (dailyCapUsdMicros: number | null = null) => ({ id: 'w1', dailyCapUsdMicros }) as never;

beforeEach(() => {
  jest.clearAllMocks();
  delete process.env.PRICE_QUERY_USD;
  mockUserFindByPk.mockResolvedValue({ id: OWNER, balanceUsdMicros: 5_000_000, subscriptionStatus: 'none' });
  mockSum.mockResolvedValue(0);
});

it('review: concurrent answers must not charge beyond the daily cap',async()=>{
 let spent=980_000;
 mockSum.mockImplementation(()=>Promise.resolve(-spent));
 mockChargeFee.mockImplementation(async()=>{spent+=20_000;return {outcome:'charged',usdMicros:20_000,balanceUsdMicros:5_000_000-spent,tokenTransactionId:'fee'};});
 const gates=await Promise.all(Array.from({length:100},()=>widgetPreflight(widget(),OWNER)));
 await Promise.all(gates.map((g,i)=>g.ok?chargeWidgetAnswer(widget(),OWNER,`answer-${i}`):null));
 expect(spent).toBeLessThanOrEqual(1_000_000);
});
