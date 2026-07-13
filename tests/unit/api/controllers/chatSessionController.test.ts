import { describe, it, expect, beforeEach, jest } from '@jest/globals';

// Create mock functions that can be used in mocks
const mockFn = () => jest.fn();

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
    define: mockFn().mockReturnValue({}),
    sync: mockFn(),
    authenticate: mockFn(),
    models: {}
  }
}));

jest.mock('@/db/models/ChatSession', () => ({
  __esModule: true,
  default: { findOne: mockFn(), findByPk: mockFn(), create: mockFn(), findAll: mockFn(), init: mockFn() }
}));

jest.mock('@/db/models/ChatMessage', () => ({
  __esModule: true,
  default: { findOne: mockFn(), findByPk: mockFn(), create: mockFn(), findAll: mockFn(), init: mockFn() }
}));

jest.mock('@/db/models/Channel', () => ({
  __esModule: true,
  default: { findOne: mockFn(), findByPk: mockFn(), create: mockFn(), init: mockFn() }
}));

// The resolver reads Folder — mocked here, but the RESOLVER ITSELF IS REAL.
// Mocking the resolver would defeat the purpose of this regression test (F-01).
jest.mock('@/db/models/Folder', () => ({
  __esModule: true,
  default: { findOne: mockFn(), findByPk: mockFn(), create: mockFn(), init: mockFn() }
}));

jest.mock('@/db/models/Widget', () => ({
  __esModule: true,
  default: { findOne: mockFn(), findByPk: mockFn(), create: mockFn(), init: mockFn() }
}));

jest.mock('@/db/models/User', () => ({
  __esModule: true,
  default: { findOne: mockFn(), findByPk: mockFn(), create: mockFn(), init: mockFn() }
}));

jest.mock('@/config/logger', () => ({
  __esModule: true,
  logger: { info: mockFn(), warn: mockFn(), error: mockFn(), debug: mockFn() }
}));

// Now import after mocks are set up
import { createChatSession, getOrCreateChatSession } from '@/api/controllers/chatSessionController';
import ChatSession from '@/db/models/ChatSession';
import Channel from '@/db/models/Channel';
import Folder from '@/db/models/Folder';
// The REAL resolver — imported to pin the controller's stored value to the resolver's own output,
// so the two can never drift apart (D-03: the resolver is the single owner of context resolution).
import { resolveForChannel } from '@/services/context/knowledgeContextResolver';

type MockFn = jest.Mock<any>;

const mockSessionCreate = ChatSession.create as unknown as MockFn;
const mockSessionFindOne = ChatSession.findOne as unknown as MockFn;
const mockChannelFindOne = Channel.findOne as unknown as MockFn;
const mockFolderFindByPk = Folder.findByPk as unknown as MockFn;

const CHANNEL_ID = 'chan-uuid';
const USER_ID = 'u1';
const FOLDER_SLUG = 'ai-news-daily';

/** A foldered channel — resolves to its folder's slug. */
const foldereredChannel = () => ({
  id: CHANNEL_ID,
  userId: USER_ID,
  name: 'AI News',
  folderId: 'f1'
});

/** A legacy folderless channel — resolves to channel.id (F-03). */
const legacyChannel = () => ({
  id: CHANNEL_ID,
  userId: USER_ID,
  name: 'AI News',
  folderId: null
});

describe('Chat Session Controller — contextId resolution (F-01 / KC-03)', () => {
  let req: any;
  let res: any;
  let next: any;

  beforeEach(() => {
    jest.clearAllMocks();

    req = {
      resolvedUser: { id: USER_ID },
      body: {},
      params: {}
    };

    res = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn()
    };

    next = jest.fn();

    mockSessionCreate.mockResolvedValue({ id: 'session-1' });
  });

  describe('createChatSession — POST /api/chat-sessions', () => {
    beforeEach(() => {
      req.body = { channelId: CHANNEL_ID, title: 'My chat' };
    });

    it('persists the FOLDER SLUG as contextId for a foldered channel (F-01)', async () => {
      mockChannelFindOne.mockResolvedValue(foldereredChannel());
      mockFolderFindByPk.mockResolvedValue({ id: 'f1', slug: FOLDER_SLUG });

      await createChatSession(req, res, next);

      expect(next).not.toHaveBeenCalled();
      expect(mockSessionCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          channelId: CHANNEL_ID,
          contextId: FOLDER_SLUG // <-- the folder slug, NOT the channelId. This is F-01.
        })
      );

      // Explicit anti-regression assertion: the raw channelId must NEVER be stored.
      const created = mockSessionCreate.mock.calls[0][0] as any;
      expect(created.contextId).not.toBe(CHANNEL_ID);
      expect(created.contextId).toBe(FOLDER_SLUG);
    });

    it('persists channel.id as contextId for a LEGACY folderless channel (F-03 preserved)', async () => {
      mockChannelFindOne.mockResolvedValue(legacyChannel());

      await createChatSession(req, res, next);

      expect(mockSessionCreate).toHaveBeenCalledWith(
        expect.objectContaining({ contextId: CHANNEL_ID })
      );
      // A folderless channel must not trigger a folder lookup.
      expect(mockFolderFindByPk).not.toHaveBeenCalled();
    });

    it('falls back to channel.id when the folder row is missing', async () => {
      mockChannelFindOne.mockResolvedValue(foldereredChannel());
      mockFolderFindByPk.mockResolvedValue(null);

      await createChatSession(req, res, next);

      expect(mockSessionCreate).toHaveBeenCalledWith(
        expect.objectContaining({ contextId: CHANNEL_ID })
      );
    });

    it('falls back to channel.id when the folder has a null slug', async () => {
      mockChannelFindOne.mockResolvedValue(foldereredChannel());
      mockFolderFindByPk.mockResolvedValue({ id: 'f1', slug: null });

      await createChatSession(req, res, next);

      expect(mockSessionCreate).toHaveBeenCalledWith(
        expect.objectContaining({ contextId: CHANNEL_ID })
      );
    });

    it('stores exactly what resolveForChannel returns — controller and resolver cannot drift (D-03)', async () => {
      const channel = foldereredChannel();
      mockChannelFindOne.mockResolvedValue(channel);
      mockFolderFindByPk.mockResolvedValue({ id: 'f1', slug: FOLDER_SLUG });

      await createChatSession(req, res, next);

      const created = mockSessionCreate.mock.calls[0][0] as any;
      const expected = await resolveForChannel(channel as any);

      expect(created.contextId).toBe(expected.contextId);
      expect(expected.source).toBe('folder-slug');
    });

    it('404s and never creates a session when the channel is not owned by the caller (T-22-11)', async () => {
      mockChannelFindOne.mockResolvedValue(null);

      await createChatSession(req, res, next);

      // The ownership check must stay STRICTLY ahead of the resolver.
      expect(mockSessionCreate).not.toHaveBeenCalled();
      expect(mockFolderFindByPk).not.toHaveBeenCalled();
      expect(next).toHaveBeenCalledWith(
        expect.objectContaining({ statusCode: 404 })
      );
    });
  });

  describe('getOrCreateChatSession', () => {
    beforeEach(() => {
      req.params = { channelId: CHANNEL_ID };
    });

    it('creates a session carrying the FOLDER SLUG as contextId (F-01)', async () => {
      mockChannelFindOne.mockResolvedValue(foldereredChannel());
      mockFolderFindByPk.mockResolvedValue({ id: 'f1', slug: FOLDER_SLUG });
      mockSessionFindOne.mockResolvedValue(null); // no active session -> create

      await getOrCreateChatSession(req, res, next);

      expect(next).not.toHaveBeenCalled();
      expect(mockSessionCreate).toHaveBeenCalledWith(
        expect.objectContaining({ contextId: FOLDER_SLUG })
      );

      const created = mockSessionCreate.mock.calls[0][0] as any;
      expect(created.contextId).not.toBe(CHANNEL_ID);
    });

    it('creates a session with channel.id for a legacy folderless channel (F-03 preserved)', async () => {
      mockChannelFindOne.mockResolvedValue(legacyChannel());
      mockSessionFindOne.mockResolvedValue(null);

      await getOrCreateChatSession(req, res, next);

      expect(mockSessionCreate).toHaveBeenCalledWith(
        expect.objectContaining({ contextId: CHANNEL_ID })
      );
    });

    it('returns an existing active session untouched and does NOT create (legacy rows are KC-12/Phase 23)', async () => {
      const existing = { id: 'session-existing', contextId: CHANNEL_ID };
      mockChannelFindOne.mockResolvedValue(foldereredChannel());
      mockSessionFindOne.mockResolvedValue(existing);

      await getOrCreateChatSession(req, res, next);

      expect(mockSessionCreate).not.toHaveBeenCalled();
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({
          status: 'success',
          data: { chatSession: existing }
        })
      );
    });
  });
});
