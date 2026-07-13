import { describe, it, expect, beforeEach, jest } from '@jest/globals';

// Create mock functions before mocks
const mockCreateRun = jest.fn<any>();
const mockCanStartRun = jest.fn<any>();
const mockExecuteRun = jest.fn<any>();
const mockCheckChatServiceHealth = jest.fn<any>();
const mockAuthenticateAndVerifyOwnership = jest.fn<any>();

// Mock all dependencies BEFORE importing the controller
// KC-16: the resolver now imports the KnowledgeContext model, so it must be mocked here
// alongside the other models — otherwise the real model loads src/config/db and this suite
// (which stubs config/environment) blows up at import time.
jest.mock('../../../../src/db/models/KnowledgeContext', () => ({
  __esModule: true,
  default: {
    findByPk: jest.fn(),
    findOne: jest.fn(),
    bulkCreate: jest.fn(),
  },
}));

jest.mock('@/config/db', () => ({
  __esModule: true,
  default: {
    define: jest.fn().mockReturnValue({}),
    sync: jest.fn(),
    authenticate: jest.fn(),
    models: {}
  }
}));

jest.mock('@/config/logger', () => ({
  __esModule: true,
  logger: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  }
}));

jest.mock('@/services/eval/evalRunService', () => ({
  __esModule: true,
  evalRunService: { createRun: mockCreateRun }
}));

jest.mock('@/services/eval/evalRunnerService', () => ({
  __esModule: true,
  evalRunnerService: { canStartRun: mockCanStartRun, executeRun: mockExecuteRun, checkChatServiceHealth: mockCheckChatServiceHealth }
}));

jest.mock('@/services/eval/evalRunResultService', () => ({
  __esModule: true,
  evalRunResultService: { countCompletedByRunId: jest.fn() }
}));

jest.mock('@/api/controllers/evalController', () => ({
  __esModule: true,
  authenticateAndVerifyOwnership: mockAuthenticateAndVerifyOwnership,
}));

jest.mock('@/db/models/Widget', () => ({
  __esModule: true,
  default: { findByPk: jest.fn() }
}));

// KC-10: the controller now imports the knowledge-context resolver (for the collection-info
// fallback), which pulls in the Channel + Folder models. Mock them, or the real Sequelize models
// initialize against a mocked db and the suite fails to load.
jest.mock('@/db/models/Channel', () => ({
  __esModule: true,
  default: { findByPk: jest.fn() }
}));

jest.mock('@/db/models/Folder', () => ({
  __esModule: true,
  default: { findByPk: jest.fn() }
}));

jest.mock('@qdrant/js-client-rest', () => ({
  QdrantClient: jest.fn()
}));

// Now import after mocks are set up
import { triggerRun } from '@/api/controllers/evalRunController';

type MockFn = jest.Mock<any>;

describe('evalRunController', () => {
  let req: any;
  let res: any;
  let next: any;

  beforeEach(() => {
    jest.clearAllMocks();

    req = {
      params: { widgetId: 'w1' },
      body: { suiteIds: ['s1'] },
      user: { userId: 'u1' },
    };

    res = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
    };

    next = jest.fn();

    // Default: auth succeeds
    mockAuthenticateAndVerifyOwnership.mockResolvedValue({ userId: 'u1' });

    // Default: health check passes
    mockCheckChatServiceHealth.mockResolvedValue({ healthy: true });
  });

  describe('triggerRun', () => {
    it('returns 202 with { run: { id, status } } shape', async () => {
      mockCanStartRun.mockReturnValue({ allowed: true });
      mockCreateRun.mockResolvedValue({ id: 'run-123', status: 'pending' });
      mockExecuteRun.mockResolvedValue(undefined);

      await triggerRun(req, res, next);

      expect(res.status).toHaveBeenCalledWith(202);

      const jsonArg = (res.json as MockFn).mock.calls[0][0] as any;
      expect(jsonArg).toEqual({
        status: 'success',
        data: { run: { id: 'run-123', status: 'pending' } },
      });

      // Guard against regression: data must NOT have a top-level runId
      expect(jsonArg.data).not.toHaveProperty('runId');
    });

    it('returns 429 when concurrency limit reached', async () => {
      mockCanStartRun.mockReturnValue({ allowed: false, reason: 'Limit reached' });

      await triggerRun(req, res, next);

      expect(res.status).toHaveBeenCalledWith(429);
      const jsonArg = (res.json as MockFn).mock.calls[0][0] as any;
      expect(jsonArg.status).toBe('error');
      expect(jsonArg.message).toBe('Limit reached');
    });

    it('returns 503 when chat-copilot is unreachable', async () => {
      mockCanStartRun.mockReturnValue({ allowed: true });
      mockCheckChatServiceHealth.mockResolvedValue({ healthy: false });

      await triggerRun(req, res, next);

      expect(res.status).toHaveBeenCalledWith(503);
      const jsonArg = (res.json as MockFn).mock.calls[0][0] as any;
      expect(jsonArg.status).toBe('error');
      expect(jsonArg.code).toBe('SERVICE_UNAVAILABLE');
      expect(jsonArg.message).toContain('unavailable');

      // Verify no run was created
      expect(mockCreateRun).not.toHaveBeenCalled();
    });

    it('does not check health if concurrency check fails', async () => {
      mockCanStartRun.mockReturnValue({ allowed: false, reason: 'Limit reached' });

      await triggerRun(req, res, next);

      expect(mockCheckChatServiceHealth).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(429);
    });
  });
});
