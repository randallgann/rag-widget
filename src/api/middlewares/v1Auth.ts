import { Request, Response, NextFunction } from 'express';
import { programmaticApiKeyService } from '../../services/programmaticApiKey/programmaticApiKeyService';
import { problems } from './problemDetails';
import { ProgrammaticPrincipal } from '../../types/programmaticApi';

// Extend Express Request type to include the programmatic principal
declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      principal?: ProgrammaticPrincipal;
    }
  }
}

/**
 * API-key authentication for the /v1 programmatic surface (B3).
 *
 * Reads X-API-Key, looks the key up deterministically by its indexed key_id,
 * and verifies the secret hash in constant time — never the O(n) bcrypt scan
 * the widget apiKeyAuth uses. Attaches the principal to the request.
 */
export const v1ApiKeyAuth = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const presented = req.header('X-API-Key');

    if (!presented) {
      throw problems.unauthorized('Missing X-API-Key header.');
    }

    const { principal, failure } = await programmaticApiKeyService.verifyKey(presented.trim());

    if (!principal) {
      if (failure === 'revoked') {
        throw problems.unauthorized('API key has been revoked.');
      }
      if (failure === 'expired') {
        throw problems.unauthorized('API key has expired.');
      }
      // malformed / not_found / bad_secret are deliberately indistinguishable
      throw problems.unauthorized('Invalid API key.');
    }

    req.principal = principal;
    next();
  } catch (error) {
    next(error);
  }
};
