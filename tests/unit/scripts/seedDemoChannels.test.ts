/**
 * The sample-widget seeder's CLI (src/scripts/seed-demo-channels.ts): the channel list the landing
 * page depends on, the dry-run default and the usage path.
 */
const mockSeedSampleWidget = jest.fn();
const mockFindSampleWidget = jest.fn();
const mockClose = jest.fn().mockResolvedValue(undefined);

jest.mock('../../../src/config/db', () => ({ __esModule: true, default: { close: mockClose } }));
jest.mock('../../../src/services/demo/demoWidgetService', () => ({
  seedSampleWidget: mockSeedSampleWidget,
  findSampleWidget: mockFindSampleWidget,
}));

import { main, SAMPLE_CHANNELS } from '../../../src/scripts/seed-demo-channels';

describe('seed-demo-channels CLI', () => {
  let lines: string[];
  let logSpy: jest.SpyInstance;

  beforeEach(() => {
    jest.clearAllMocks();
    lines = [];
    logSpy = jest.spyOn(console, 'log').mockImplementation((line: string) => { lines.push(line); });
  });

  afterEach(() => logSpy.mockRestore());

  it('lists the four channels the landing page has build args for', () => {
    expect(SAMPLE_CHANNELS.map((c) => c.env)).toEqual(['FREECODECAMP', 'CRASHCOURSE', '3BLUE1BROWN', 'LEX_FRIDMAN']);
    expect(new Set(SAMPLE_CHANNELS.map((c) => c.name)).size).toBe(4);
  });

  it('is a dry run by default: it reads, never seeds', async () => {
    mockFindSampleWidget.mockResolvedValueOnce({ widgetId: 'w-1', status: 'completed', vectorCount: 12 }).mockResolvedValue(null);

    expect(await main(['node', 'seed'])).toBe(0);

    expect(mockSeedSampleWidget).not.toHaveBeenCalled();
    expect(lines[0]).toContain('EXISTS  freecodecamp status=completed vectors=12 NEXT_PUBLIC_DEMO_WIDGET_FREECODECAMP=w-1');
    expect(lines[1]).toContain('MISSING crashcourse');
    expect(lines[lines.length - 1]).toContain('dry run');
    expect(mockClose).toHaveBeenCalled();
  });

  it('with --apply --only seeds that one channel and prints its build arg', async () => {
    mockSeedSampleWidget.mockResolvedValue({ widgetId: 'w-2', contentSourceId: 'cs-2', created: true, queued: true, status: 'processing' });

    expect(await main(['node', 'seed', '--only', 'crashcourse', '--apply'])).toBe(0);

    expect(mockSeedSampleWidget).toHaveBeenCalledTimes(1);
    expect(mockSeedSampleWidget).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'CrashCourse', videoUrl: 'https://www.youtube.com/watch?v=vo4pMVb0R6M' }),
      { requeue: false },
    );
    expect(lines[0]).toBe('CREATED crashcourse status=processing NEXT_PUBLIC_DEMO_WIDGET_CRASHCOURSE=w-2');
  });

  it('reports a failed channel, keeps going and exits 1', async () => {
    mockSeedSampleWidget.mockRejectedValueOnce(new Error('pubsub down')).mockResolvedValue({ widgetId: 'w', contentSourceId: 'c', created: true, queued: true, status: 'processing' });

    expect(await main(['node', 'seed', '--apply'])).toBe(1);

    expect(mockSeedSampleWidget).toHaveBeenCalledTimes(4);
    expect(lines[0]).toBe('FAILED  freecodecamp pubsub down');
  });

  it('an unknown slug prints the usage and returns 2 without opening the database', async () => {
    expect(await main(['node', 'seed', '--only', 'nope', '--apply'])).toBe(2);
    expect(mockSeedSampleWidget).not.toHaveBeenCalled();
    expect(mockClose).not.toHaveBeenCalled();
  });
});
