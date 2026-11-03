import { Request, Response, NextFunction } from 'express';
import { problems } from './problemDetails';

/**
 * Optional sign-in for public pages (#51): no Authorization header means an anonymous visitor
 * (next() with nothing set). A Bearer is verified like validateAuth0Token and resolved to the
 * User row like resolveUserFromAuth0, setting req.user and req.resolvedUser. A header that is
 * present but not a valid token, or whose user does not exist, is a problem+json 401: a bad
 * token is never silently treated as anonymous.
 */
export async function optionalAuth0User(req: Request, _res: Response, next: NextFunction): Promise<void> {
  const header = req.headers.authorization;
  if (header === undefined || header === '') {
    next();
    return;
  }
  const token = header.startsWith('Bearer ') ? header.slice('Bearer '.length).trim() : '';
  if (!token) {
    next(problems.unauthorized('The Authorization header is not a Bearer token.'));
    return;
  }
  try {
    // Lazy: suites that mock config/db must not load the Auth0 client or the model graph.
    const [{ auth0Service }, { default: User }] = await Promise.all([
      import('../../services/auth/auth0Service'),
      import('../../db/models/User'),
    ]);
    const decoded = await auth0Service.verifyAccessToken(token);
    const sub = typeof decoded === 'object' && decoded !== null ? (decoded as { sub?: unknown }).sub : undefined;
    if (typeof sub !== 'string' || !sub) {
      next(problems.unauthorized('Your session is not valid; sign in again.'));
      return;
    }
    const user = await User.findOne({ where: { auth0Id: sub } });
    if (!user) {
      next(problems.unauthorized('Your session is not valid; sign in again.'));
      return;
    }
    req.user = { userId: sub, email: (decoded as { email?: string }).email ?? '' };
    req.resolvedUser = user;
    next();
  } catch {
    next(problems.unauthorized('Your session has expired; sign in again.'));
  }
}
