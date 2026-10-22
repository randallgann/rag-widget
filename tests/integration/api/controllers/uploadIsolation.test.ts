import { describe, it, expect, jest, beforeAll, beforeEach, afterAll } from '@jest/globals';
import fs from 'fs';
import os from 'os';
import path from 'path';
import express, { NextFunction, Request, Response } from 'express';
import request from 'supertest';
import { Op } from 'sequelize';

/**
 * Issue #43: Upload and Library are open to every account, so per-user scoping is proven here,
 * not assumed. Two users, A and B; the real upload, folder and library routes and controllers run
 * over HTTP. The models are in-memory fakes that honour each query's WHERE exactly as given (so a
 * query missing its user scope would leak in these tests), and the library's raw SQL is answered by
 * its :userId replacement. User A can never list, read, process, delete or file into B's things:
 * each refusal is a 404 (or B's rows are simply absent), and B's rows are unchanged.
 */

type Row = Record<string, unknown> & { id: string };

jest.mock('../../../../src/config/logger', () => ({
  __esModule: true,
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

// The caller is chosen per request by a test header (auth0|A or auth0|B).
jest.mock('../../../../src/api/middlewares/auth', () => ({
  validateAuth0Token: (_req: Request, _res: Response, next: NextFunction) => next(),
  requireAuth: (req: Request, _res: Response, next: NextFunction) => {
    req.user = { userId: String(req.headers['x-test-user']) } as Request['user'];
    next();
  },
}));
jest.mock('../../../../src/services/userService', () => ({
  userService: {
    getUserByAuth0Id: (auth0Id: string) => Promise.resolve(
      auth0Id === 'auth0|A' ? { id: 'user-A' } : auth0Id === 'auth0|B' ? { id: 'user-B' } : null
    ),
  },
}));

// ---- in-memory tables whose fakes honour the WHERE they are given ----
const mockTables: { uploads: Row[]; folders: Row[]; library: Row[]; channels: Row[]; ledger: Row[] } = {
  uploads: [], folders: [], library: [], channels: [], ledger: [],
};

function mockMatches(row: Row, where: Record<string | symbol, unknown> = {}): boolean {
  const ors = (where as Record<symbol, unknown>)[Op.or] as Array<Record<string, unknown>> | undefined;
  if (ors && !ors.some(branch => mockMatches(row, branch))) return false;
  return Object.entries(where).every(([key, cond]) => {
    const value = row[key];
    if (Array.isArray(cond)) return cond.includes(value);
    if (cond && typeof cond === 'object' && !(cond instanceof Date)) {
      const ops = cond as Record<symbol, unknown>;
      if (Op.in in ops) return (ops[Op.in] as unknown[]).includes(value);
      if (Op.ne in ops) return value !== ops[Op.ne];
      if (Op.iLike in ops) {
        const pattern = String(ops[Op.iLike]).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '.*');
        return new RegExp(`^${pattern}$`, 'i').test(String(value ?? ''));
      }
      return true; // other operators (e.g. the folder-name LOWER()) don't decide scoping here
    }
    return value === cond;
  });
}

function mockModel(table: Row[]) {
  const wrap = (row: Row) => Object.assign(row, {
    update: async (patch: Record<string, unknown>) => Object.assign(row, patch),
    destroy: async () => { table.splice(table.indexOf(row), 1); },
    toJSON: () => ({ ...row }),
  });
  return {
    findOne: async (options: { where?: Record<string, unknown> } = {}) => {
      const row = table.find(r => mockMatches(r, options.where));
      return row ? wrap(row) : null;
    },
    findByPk: async (id: string) => {
      const row = table.find(r => r.id === id);
      return row ? wrap(row) : null;
    },
    findAll: async (options: { where?: Record<string, unknown> } = {}) => table.filter(r => mockMatches(r, options.where)).map(wrap),
    findAndCountAll: async (options: { where?: Record<string, unknown> } = {}) => {
      const rows = table.filter(r => mockMatches(r, options.where)).map(wrap);
      return { rows, count: rows.length };
    },
    count: async (options: { where?: Record<string, unknown> } = {}) => table.filter(r => mockMatches(r, options.where)).length,
    create: async (data: Record<string, unknown>) => {
      const row = { id: `new-${table.length + 1}`, ...data } as Row;
      table.push(row);
      return wrap(row);
    },
    destroy: async (options: { where?: Record<string, unknown> } = {}) => {
      const gone = table.filter(r => mockMatches(r, options.where));
      gone.forEach(r => table.splice(table.indexOf(r), 1));
      return gone.length;
    },
  };
}

jest.mock('../../../../src/db/models/Upload', () => ({ __esModule: true, default: mockModel(mockTables.uploads) }));
jest.mock('../../../../src/db/models/Folder', () => ({ __esModule: true, default: mockModel(mockTables.folders) }));
jest.mock('../../../../src/db/models/Channel', () => ({ __esModule: true, default: mockModel(mockTables.channels) }));

// The library reads the content_library view by raw SQL; answer it the way that SQL scopes it.
const mockQueries: Array<{ sql: string; replacements: Record<string, unknown> }> = [];
jest.mock('../../../../src/config/db', () => ({
  __esModule: true,
  default: {
    query: async (sql: string, options: { replacements: Record<string, unknown> }) => {
      mockQueries.push({ sql, replacements: options.replacements });
      const userId = options.replacements.userId;
      const owned = new Set(mockTables.channels.filter(c => c.userId === userId).map(c => c.id));
      const rows = mockTables.library.filter(r => r.user_id === userId || owned.has(String(r.parent_id)));
      if (/GROUP BY source_type/.test(sql)) {
        return rows.map(r => ({ source_type: r.source_type, processing_status: r.processing_status, count: '1', total_duration: '0' }));
      }
      if (/COUNT\(\*\)/i.test(sql)) return [{ total: String(rows.length) }];
      return rows;
    },
    transaction: async () => ({ LOCK: { UPDATE: 'UPDATE' }, commit: async () => undefined, rollback: async () => undefined }),
    where: () => ({}),
    fn: () => ({}),
    col: () => ({}),
  },
}));

jest.mock('@google-cloud/storage', () => ({
  Storage: jest.fn().mockImplementation(() => ({
    bucket: () => ({
      file: () => ({
        createWriteStream: () => new (jest.requireActual('stream') as typeof import('stream')).Writable({ write(_c, _e, done) { done(); } }),
        delete: async () => undefined,
      }),
    }),
  })),
}));
const mockPublish = jest.fn(async () => 'msg');
jest.mock('@google-cloud/pubsub', () => ({ PubSub: jest.fn().mockImplementation(() => ({ topic: () => ({ publishMessage: mockPublish }) })) }));
const mockCharge = jest.fn(async () => 'charged');
const mockQuote = jest.fn(async () => ({ free: true, price_usd_micros: 0 }));
jest.mock('../../../../src/services/uploads/uploadBilling', () => ({
  __esModule: true,
  isDocumentUpload: (u: { format: string }) => ['pdf', 'docx', 'txt'].includes(u.format),
  chargeUploadAttempt: (...a: unknown[]) => mockCharge(...(a as [])),
  refundUploadAttempt: jest.fn(),
  quoteUpload: (...a: unknown[]) => mockQuote(...(a as [])),
  UploadDurationUnreadable: class extends Error {},
  UploadInsufficientBalance: class extends Error {},
  UploadQuoteConflict: class extends Error {},
}));
jest.mock('../../../../src/services/uploads/mediaDurationProbe', () => ({ probeMediaDuration: jest.fn() }));
jest.mock('../../../../src/services/billing/walletDisplay', () => ({ insufficientBalanceBody: jest.fn() }));
jest.mock('../../../../src/services/context/knowledgeContextResolver', () => ({ refForFolder: jest.fn(), collectionName: jest.fn() }));

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'upload-isolation-'));
let app: express.Express;

beforeAll(async () => {
  process.env.UPLOAD_TMP_DIR = scratch;
  const uploadRoutes = (await import('../../../../src/api/routes/uploadRoutes')).default;
  const folderRoutes = (await import('../../../../src/api/routes/folderRoutes')).default;
  const libraryRoutes = (await import('../../../../src/api/routes/libraryRoutes')).default;
  app = express();
  app.use(express.json());
  app.use('/api/uploads', uploadRoutes);
  app.use('/api/folders', folderRoutes);
  app.use('/api/library', libraryRoutes);
  app.use((error: { statusCode?: number; message: string }, _req: Request, res: Response, _next: NextFunction) => {
    res.status(error.statusCode ?? 500).json({ message: error.message });
  });
});

afterAll(() => {
  fs.rmSync(scratch, { recursive: true, force: true });
  delete process.env.UPLOAD_TMP_DIR;
});

const B_UPLOAD = { id: 'up-B', userId: 'user-B', title: 'B secret notes', originalFilename: 'b.pdf', description: null, format: 'pdf', mimeType: 'application/pdf', fileSize: 10, filePath: 'gs://bucket/uploads/user-B/b.pdf', processingStatus: 'pending', processingStartedAt: null, folderId: 'fold-B', createdAt: new Date() };
const A_UPLOAD = { id: 'up-A', userId: 'user-A', title: 'A notes', originalFilename: 'a.pdf', description: null, format: 'pdf', mimeType: 'application/pdf', fileSize: 10, filePath: 'gs://bucket/uploads/user-A/a.pdf', processingStatus: 'completed', processingStartedAt: null, folderId: null, createdAt: new Date() };

beforeEach(() => {
  jest.clearAllMocks();
  mockQueries.length = 0;
  mockTables.uploads.splice(0, mockTables.uploads.length, { ...A_UPLOAD }, { ...B_UPLOAD });
  mockTables.folders.splice(0, mockTables.folders.length,
    { id: 'fold-A', userId: 'user-A', name: 'A folder', parentId: null, slug: 'a-folder' },
    { id: 'fold-B', userId: 'user-B', name: 'B folder', parentId: null, slug: 'b-folder' });
  mockTables.channels.splice(0, mockTables.channels.length, { id: 'chan-B', userId: 'user-B' });
  mockTables.library.splice(0, mockTables.library.length,
    { id: 'up-A', user_id: 'user-A', parent_id: null, source_type: 'upload', processing_status: 'completed', title: 'A notes' },
    { id: 'up-B', user_id: 'user-B', parent_id: null, source_type: 'upload', processing_status: 'pending', title: 'B secret notes' },
    { id: 'vid-B', user_id: null, parent_id: 'chan-B', source_type: 'youtube', processing_status: 'completed', title: 'B video' });
});

const asA = (req: request.Test) => req.set('x-test-user', 'auth0|A');
const bUnchanged = () => {
  expect(mockTables.uploads.find(u => u.id === 'up-B')).toMatchObject({ processingStatus: 'pending', title: 'B secret notes' });
  expect(mockTables.folders.find(f => f.id === 'fold-B')).toMatchObject({ name: 'B folder' });
};

describe('uploads: A never sees or touches B\'s', () => {
  it('list and search show only A\'s uploads', async () => {
    const list = await asA(request(app).get('/api/uploads'));
    expect(list.status).toBe(200);
    expect(JSON.stringify(list.body)).not.toContain('up-B');
    expect(JSON.stringify(list.body)).toContain('up-A');

    const search = await asA(request(app).get('/api/uploads/search').query({ q: 'notes' }));
    expect(search.status).toBe(200);
    expect(JSON.stringify(search.body)).not.toContain('up-B');
  });

  it('stats count only A\'s uploads', async () => {
    const stats = await asA(request(app).get('/api/uploads/stats'));
    expect(stats.status).toBe(200);
    expect(JSON.stringify(stats.body)).toMatch(/"total":1\b/);
  });

  it.each([
    ['get', 'get', '/api/uploads/up-B'],
    ['status', 'get', '/api/uploads/up-B/status'],
    ['quote', 'post', '/api/uploads/up-B/quote'],
    ['process', 'post', '/api/uploads/up-B/process'],
    ['delete', 'delete', '/api/uploads/up-B'],
  ])('%s B\'s upload: 404, nothing charged, priced or published, B unchanged', async (_name, method, url) => {
    const res = await asA((request(app) as unknown as Record<string, (u: string) => request.Test>)[method](url));
    expect(res.status).toBe(404);
    expect(mockQuote).not.toHaveBeenCalled();
    expect(mockCharge).not.toHaveBeenCalled();
    expect(mockPublish).not.toHaveBeenCalled();
    expect(mockTables.uploads.some(u => u.id === 'up-B')).toBe(true);
    bUnchanged();
  });

  it('uploading into B\'s folder is a 404, and nothing is stored', async () => {
    const res = await asA(request(app).post('/api/uploads').field('folderId', 'fold-B')
      .attach('file', Buffer.from('%PDF-1.4 test'), { filename: 'mine.pdf', contentType: 'application/pdf' }));
    expect(res.status).toBe(404);
    expect(mockTables.uploads.filter(u => u.folderId === 'fold-B').map(u => u.id)).toEqual(['up-B']);
    // The temp file is gone too (#38): the controller's finally deletes it just after the response.
    for (let i = 0; i < 50 && fs.readdirSync(scratch).length; i++) await new Promise(r => setTimeout(r, 20));
    expect(fs.readdirSync(scratch)).toEqual([]);
  });
});

describe('library: A sees only A\'s content', () => {
  it.each(['/api/library', '/api/library/search?q=notes'])('%s is scoped to A (by the SQL\'s :userId)', async url => {
    const res = await asA(request(app).get(url));
    expect(res.status).toBe(200);
    expect(JSON.stringify(res.body)).not.toMatch(/up-B|vid-B/);
    expect(mockQueries.length).toBeGreaterThan(0);
    for (const q of mockQueries) {
      expect(q.replacements.userId).toBe('user-A');
      expect(q.sql).toMatch(/user_id = :userId/);
    }
  });

  it('stats count only A\'s content', async () => {
    const res = await asA(request(app).get('/api/library/stats'));
    expect(res.status).toBe(200);
    expect(res.body.data.total).toMatchObject({ completed: 1, pending: 0 });
    expect(res.body.data.youtube.completed).toBe(0);
    expect(mockQueries.every(q => q.replacements.userId === 'user-A')).toBe(true);
  });
});

describe('folders: A never sees or touches B\'s', () => {
  it('list and tree show only A\'s folders', async () => {
    for (const url of ['/api/folders', '/api/folders/tree']) {
      const res = await asA(request(app).get(url));
      expect(res.status).toBe(200);
      expect(JSON.stringify(res.body)).not.toContain('fold-B');
    }
  });

  it.each([
    ['get', 'get', '/api/folders/fold-B'],
    ['update', 'put', '/api/folders/fold-B'],
    ['delete', 'delete', '/api/folders/fold-B'],
  ])('%s B\'s folder: 404 and B\'s folder unchanged', async (_name, method, url) => {
    const res = await asA((request(app) as unknown as Record<string, (u: string) => request.Test>)[method](url).send({ name: 'Taken over' }));
    expect(res.status).toBe(404);
    expect(mockTables.folders.some(f => f.id === 'fold-B')).toBe(true);
    bUnchanged();
  });
});
