/**
 * authController.demoIntent.test.ts
 * Owner: 17-05 / Task 1 / Wave 3
 *
 * Asserts the demoIntent session passthrough behaviour:
 *   - initiateLogin stores demoIntent when query params are present
 *   - handleCallback consumes demoIntent once, calls adoptDemoContent, and builds
 *     a redirect URL that carries demo_widget_id
 *   - checkoutIntent and demoIntent are independent (Pitfall 4 / T-17-CrossClear)
 */

import { Request, Response } from 'express';

// ── module mocks ──────────────────────────────────────────────────────────────

jest.mock('crypto', () => {
  const actual = jest.requireActual('crypto');
  return {
    ...actual,
    randomBytes: jest.fn(() => Buffer.from('aabbccdd'.repeat(4), 'hex')),
  };
});

const mockGenerateCodeVerifier = jest.fn(() => 'mock-code-verifier');
const mockGenerateCodeChallenge = jest.fn(() => 'mock-code-challenge');
const mockExtractPayloadAttributes = jest.fn(() => ({
  sub: 'auth0|test-user-id',
  nickname: 'testuser',
  name: 'Test User',
  email: 'test@example.com',
  picture: '',
}));

jest.mock('../../../../src/utils/pkceUtils', () => ({
  generateCodeVerifier: mockGenerateCodeVerifier,
  generateCodeChallenge: mockGenerateCodeChallenge,
  extractPayloadAttributes: mockExtractPayloadAttributes,
}));

const mockExchangeCodeWithPKCE = jest.fn().mockResolvedValue({
  access_token: 'mock-access-token',
  id_token: 'mock-id-token',
  refresh_token: 'mock-refresh-token',
  expires_in: 3600,
});
const mockExtractIdToken = jest.fn().mockResolvedValue({
  sub: 'auth0|test-user-id',
  nickname: 'testuser',
  name: 'Test User',
  email: 'test@example.com',
  picture: '',
});
const mockVerifyAccessToken = jest.fn().mockResolvedValue({ sub: 'auth0|test-user-id' });

const mockGetUserProfile = jest.fn();

jest.mock('../../../../src/services/auth/auth0Service', () => ({
  auth0Service: {
    exchangeCodeWithPKCE: mockExchangeCodeWithPKCE,
    extractIdToken: mockExtractIdToken,
    verifyAccessToken: mockVerifyAccessToken,
    getUserProfile: mockGetUserProfile,
  },
}));

const mockFindOrCreateUser = jest.fn().mockResolvedValue({
  id: 'new-user-uuid',
  email: 'test@example.com',
  name: 'Test User',
});
const mockGetRoleFromAppMetadata = jest.fn().mockResolvedValue(null);

jest.mock('../../../../src/services/userService', () => ({
  userService: {
    findOrCreateUser: mockFindOrCreateUser,
    updateUser: jest.fn().mockResolvedValue(undefined),
  },
}));

jest.mock('../../../../src/services/auth/auth0ManagementService', () => ({
  auth0ManagementService: {
    getRoleFromAppMetadata: mockGetRoleFromAppMetadata,
  },
}));

jest.mock('../../../../src/services/userActivityService', () => ({
  userActivityService: {
    logActivity: jest.fn().mockResolvedValue(undefined),
  },
}));

jest.mock('../../../../src/services/sessionService', () => ({
  getSessionForUser: jest.fn(),
  updateUserSession: jest.fn(),
  storeUserRefreshToken: jest.fn().mockResolvedValue(undefined),
}));

const mockAdoptDemoContent = jest.fn().mockResolvedValue(undefined);

jest.mock('../../../../src/services/demo/demoWidgetService', () => ({
  adoptDemoContent: mockAdoptDemoContent,
}));

jest.mock('../../../../src/config/environment', () => ({
  config: {
    auth: {
      auth0: {
        domain: 'test.auth0.com',
        clientId: 'test-client-id',
        callbackUrl: 'http://localhost:3001/api/auth/callback',
        audience: 'test-audience',
      },
    },
  },
}));

// ── helpers ───────────────────────────────────────────────────────────────────

function buildMockSession(overrides: Record<string, any> = {}): any {
  const data: Record<string, any> = { ...overrides };
  return {
    ...data,
    save: jest.fn((cb: (err: null) => void) => cb(null)),
    destroy: jest.fn(),
  };
}

function buildMockRequest(overrides: Partial<Request> = {}): Partial<Request> {
  return {
    query: {},
    headers: { host: 'localhost:3001' },
    protocol: 'http',
    get: jest.fn((key: string) => (key === 'host' ? 'localhost:3001' : '')) as any,
    cookies: {},
    ip: '127.0.0.1',
    ...overrides,
  };
}

function buildMockResponse(): Partial<Response> {
  return {
    redirect: jest.fn(),
    cookie: jest.fn(),
  };
}

// ── import controller under test ──────────────────────────────────────────────

import { initiateLogin, handleCallback, getUserProfile, safeReturnTo, returnToWithStateToken } from '../../../../src/api/controllers/authController';

/** Response double that captures status() + json() for assertions. */
function buildJsonResponse(): { res: Response; status: jest.Mock; json: jest.Mock } {
  const json = jest.fn();
  const status = jest.fn().mockReturnValue({ json });
  const res = { status, json } as unknown as Response;
  return { res, status, json };
}

// ── test suite ────────────────────────────────────────────────────────────────

describe('authController — demoIntent session passthrough', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  // ── initiateLogin ────────────────────────────────────────────────────────────

  describe('initiateLogin', () => {
    it('forwards screen_hint=signup to Auth0 so the sign-up form opens', () => {
      const session = buildMockSession();
      const req = buildMockRequest({
        query: { screen_hint: 'signup' },
        session: session as any,
        sessionID: 'test-session-id',
      }) as Request;
      const res = buildMockResponse() as Response;

      initiateLogin(req, res);

      const url = (res.redirect as jest.Mock).mock.calls[0][0] as string;
      expect(url).toContain('&screen_hint=signup');
    });

    it('sends no screen_hint for a plain login or any other value', () => {
      for (const query of [{}, { screen_hint: 'login' }, { screen_hint: ['signup', 'x'] }, { screen_hint: 'signup&prompt=none' }]) {
        const session = buildMockSession();
        const req = buildMockRequest({
          query: query as Request['query'],
          session: session as any,
          sessionID: 'test-session-id',
        }) as Request;
        const res = buildMockResponse() as Response;

        initiateLogin(req, res);

        const url = (res.redirect as jest.Mock).mock.calls[0][0] as string;
        expect(url).not.toContain('screen_hint');
      }
    });

    it('stores demoIntent in session when demoWidgetId query param is present', () => {
      const session = buildMockSession();
      const req = buildMockRequest({
        query: { demoWidgetId: 'demo-widget-123' },
        session: session as any,
        sessionID: 'test-session-id',
      }) as Request;
      const res = buildMockResponse() as Response;

      initiateLogin(req, res);

      expect(session.demoIntent).toEqual({
        demoWidgetId: 'demo-widget-123',
        youtubeUrl: undefined,
      });
    });

    it('stores optional demoYoutubeUrl in demoIntent when provided', () => {
      const session = buildMockSession();
      const req = buildMockRequest({
        query: {
          demoWidgetId: 'demo-widget-456',
          demoYoutubeUrl: 'https://www.youtube.com/watch?v=abc123',
        },
        session: session as any,
        sessionID: 'test-session-id',
      }) as Request;
      const res = buildMockResponse() as Response;

      initiateLogin(req, res);

      expect(session.demoIntent).toEqual({
        demoWidgetId: 'demo-widget-456',
        youtubeUrl: 'https://www.youtube.com/watch?v=abc123',
      });
    });

    it('clears stale demoIntent when demoWidgetId query param is absent', () => {
      const session = buildMockSession({
        demoIntent: { demoWidgetId: 'stale-id', youtubeUrl: 'https://youtube.com/stale' },
      });
      const req = buildMockRequest({
        query: {},
        session: session as any,
        sessionID: 'test-session-id',
      }) as Request;
      const res = buildMockResponse() as Response;

      initiateLogin(req, res);

      expect(session.demoIntent).toBeUndefined();
    });

    it('does NOT clear checkoutIntent when demoWidgetId is present (independent intents)', () => {
      const session = buildMockSession({
        checkoutIntent: { plan: 'creator' },
      });
      const req = buildMockRequest({
        query: { demoWidgetId: 'demo-widget-789' },
        session: session as any,
        sessionID: 'test-session-id',
      }) as Request;
      const res = buildMockResponse() as Response;

      initiateLogin(req, res);

      // demoIntent is set
      expect(session.demoIntent).toEqual({
        demoWidgetId: 'demo-widget-789',
        youtubeUrl: undefined,
      });
      // checkoutIntent is NOT cleared
      expect(session.checkoutIntent).toEqual({ plan: 'creator' });
    });

    it('does NOT clear checkoutIntent when demoWidgetId is absent (independent intents)', () => {
      const session = buildMockSession({
        checkoutIntent: { plan: 'studio' },
        demoIntent: { demoWidgetId: 'old-id' },
      });
      const req = buildMockRequest({
        query: {},
        session: session as any,
        sessionID: 'test-session-id',
      }) as Request;
      const res = buildMockResponse() as Response;

      initiateLogin(req, res);

      // demoIntent cleared (stale)
      expect(session.demoIntent).toBeUndefined();
      // checkoutIntent still untouched
      expect(session.checkoutIntent).toEqual({ plan: 'studio' });
    });
  });

  // ── handleCallback ────────────────────────────────────────────────────────────

  describe('handleCallback', () => {
    const VALID_STATE = 'valid-csrf-state';

    function buildCallbackSession(overrides: Record<string, any> = {}): any {
      return buildMockSession({
        authState: VALID_STATE,
        codeVerifier: 'mock-code-verifier',
        ...overrides,
      });
    }

    function buildCallbackRequest(sessionOverrides: Record<string, any> = {}): Partial<Request> {
      const session = buildCallbackSession(sessionOverrides);
      return buildMockRequest({
        query: { code: 'auth-code-123', state: VALID_STATE },
        headers: { host: 'localhost:3001' },
        session: session as any,
        sessionID: 'test-session-id',
      });
    }

    it('reads and deletes demoIntent from session (one-time consume / no replay)', async () => {
      const req = buildCallbackRequest({
        demoIntent: { demoWidgetId: 'consume-me', youtubeUrl: 'https://youtube.com/watch?v=xyz' },
      }) as Request;
      const res = buildMockResponse() as Response;
      const next = jest.fn();

      await handleCallback(req, res, next);

      // session.demoIntent should have been deleted (consume-once)
      expect(req.session!.demoIntent).toBeUndefined();
      expect(next).not.toHaveBeenCalledWith(expect.any(Error));
    });

    it('calls adoptDemoContent with the resolved userId and demoWidgetId', async () => {
      const req = buildCallbackRequest({
        demoIntent: { demoWidgetId: 'adopt-me', youtubeUrl: 'https://youtube.com/watch?v=abc' },
      }) as Request;
      const res = buildMockResponse() as Response;
      const next = jest.fn();

      await handleCallback(req, res, next);

      // adoptDemoContent is fire-and-forget (dynamic import), give it a tick
      await Promise.resolve();

      expect(mockAdoptDemoContent).toHaveBeenCalledWith('adopt-me', 'new-user-uuid');
      expect(next).not.toHaveBeenCalledWith(expect.any(Error));
    });

    it('redirects to dashboard with demo_widget_id query param when demoIntent present', async () => {
      const req = buildCallbackRequest({
        demoIntent: { demoWidgetId: 'redirect-me', youtubeUrl: 'https://youtube.com/watch?v=zzz' },
      }) as Request;
      const res = buildMockResponse() as Response;
      const next = jest.fn();

      await handleCallback(req, res, next);

      expect(res.redirect).toHaveBeenCalledWith(
        expect.stringContaining('demo_widget_id=redirect-me')
      );
    });

    it('falls back to standard dashboard redirect when demoIntent is absent', async () => {
      const req = buildCallbackRequest() as Request;
      const res = buildMockResponse() as Response;
      const next = jest.fn();

      await handleCallback(req, res, next);

      const redirectArg = (res.redirect as jest.Mock).mock.calls[0]?.[0] as string;
      expect(redirectArg).toBeDefined();
      expect(redirectArg).toContain('state_token=');
      expect(redirectArg).not.toContain('demo_widget_id');
    });
  });

  // ── getUserProfile — not-provisioned signal ──────────────────────────────────
  describe('getUserProfile', () => {
    const reqFor = (userId: string) =>
      buildMockRequest({ user: { userId } } as Partial<Request>) as Request;
    const next = jest.fn();

    it('returns 403 + USER_NOT_PROVISIONED when the identity has no local user', async () => {
      mockGetUserProfile.mockResolvedValueOnce(null);
      const { res, status, json } = buildJsonResponse();

      await getUserProfile(reqFor('auth0|69bc4e2991d6b0166732c3a9'), res, next);

      expect(status).toHaveBeenCalledWith(403);
      expect(json).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'error', code: 'USER_NOT_PROVISIONED' })
      );
      expect(next).not.toHaveBeenCalled();
    });

    it('returns 200 with the user when a local record exists', async () => {
      mockGetUserProfile.mockResolvedValueOnce({
        id: 'u1', auth0Id: 'google-oauth2|123', email: 'admin@example.com', role: 'admin'
      });
      const { res, json } = buildJsonResponse();

      await getUserProfile(reqFor('google-oauth2|123'), res, next);

      expect(json).toHaveBeenCalledWith(
        expect.objectContaining({
          status: 'success',
          data: expect.objectContaining({ user: expect.objectContaining({ email: 'admin@example.com' }) })
        })
      );
    });
  });
});

// ── #51: the sign-in return path for public pages ──────────────────────────────

describe('authController — returnTo (#51)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it.each([
    ['/talks', '/talks'],
    ['/talks?q=evals', '/talks?q=evals'],
    ['/talks?q=evals&conference=pycon-us&year=2026', '/talks?q=evals&conference=pycon-us&year=2026'],
    ['/ai-career?q=x', '/ai-career?q=x'],
  ])('accepts %s', (value, expected) => {
    expect(safeReturnTo(value)).toBe(expected);
  });

  it.each([
    ['https://evil.example/talks'],
    ['//evil.example/talks'],
    ['/dashboard'],
    ['/talks#frag'],
    ['/talks/../dashboard'],
    ['/talksX'],
    ['talks'],
    ['/talks?q=a\r\nSet-Cookie: x=1'],
    ['/\\evil.example'],
    [`/talks?q=${'a'.repeat(2001)}`],
    [undefined],
    [['/talks']],
  ])('rejects %p', (value) => {
    expect(safeReturnTo(value)).toBeUndefined();
  });

  it('adds the state token to the query', () => {
    expect(returnToWithStateToken('/talks', 'st')).toBe('/talks?state_token=st');
    expect(returnToWithStateToken('/talks?q=evals', 'st')).toBe('/talks?q=evals&state_token=st');
  });

  function login(query: Record<string, unknown>, sessionValues: Record<string, unknown> = {}) {
    const session = buildMockSession(sessionValues);
    const req = buildMockRequest({ query: query as never, session: session as never, sessionID: 'sid' }) as Request;
    initiateLogin(req, buildMockResponse() as Response);
    return session;
  }

  it('initiateLogin keeps an allowed returnTo in the session and drops anything else (and a stale value)', () => {
    expect(login({ returnTo: '/talks?q=evals' }).returnTo).toBe('/talks?q=evals');
    expect(login({ returnTo: 'https://evil.example' }).returnTo).toBeUndefined();
    expect(login({}, { returnTo: '/talks?q=old' }).returnTo).toBeUndefined();
    // Independent of the other intents.
    const both = login({ returnTo: '/talks', demoWidgetId: 'd1' }, { checkoutIntent: { plan: 'creator' } });
    expect(both.returnTo).toBe('/talks');
    expect(both.demoIntent).toEqual({ demoWidgetId: 'd1', youtubeUrl: undefined });
    expect(both.checkoutIntent).toEqual({ plan: 'creator' });
  });

  async function callback(sessionValues: Record<string, unknown>) {
    const session = buildMockSession({ authState: 'valid-csrf-state', codeVerifier: 'mock-code-verifier', ...sessionValues });
    const req = buildMockRequest({
      query: { code: 'auth-code-123', state: 'valid-csrf-state' } as never,
      headers: { host: 'localhost:3001' },
      session: session as never,
      sessionID: 'sid',
    }) as Request;
    const res = buildMockResponse() as Response;
    const next = jest.fn();
    await handleCallback(req, res, next);
    expect(next).not.toHaveBeenCalledWith(expect.any(Error));
    return { url: (res.redirect as jest.Mock).mock.calls[0]?.[0] as string, session };
  }

  it('handleCallback returns to the page with the state token, consuming returnTo once', async () => {
    const { url, session } = await callback({ returnTo: '/talks?q=evals' });
    expect(url).toMatch(/^http:\/\/localhost:3001\/talks\?q=evals&state_token=[^&]+$/);
    expect(session.returnTo).toBeUndefined();
  });

  it('without returnTo, or with a value that fails the allowlist, it is the dashboard as before', async () => {
    expect((await callback({})).url).toMatch(/^http:\/\/localhost:3001\/dashboard\?state_token=[^&]+$/);
    expect((await callback({ returnTo: '//evil.example' })).url).toMatch(/\/dashboard\?state_token=/);
  });

  it('a demo intent keeps its dashboard landing over a returnTo', async () => {
    const { url } = await callback({ returnTo: '/talks', demoIntent: { demoWidgetId: 'd1' } });
    expect(url).toContain('/dashboard?state_token=');
    expect(url).toContain('demo_widget_id=d1');
  });
});
