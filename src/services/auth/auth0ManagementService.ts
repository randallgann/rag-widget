import { ManagementClient } from 'auth0';
import { createLogger } from '../../utils/logger';

const logger = createLogger('AUTH0-MGMT');

/**
 * Service for Auth0 Management API calls.
 * Used to read app_metadata.role on login and sync it to the local DB.
 *
 * Requires env vars:
 *   AUTH0_MANAGEMENT_CLIENT_ID    — M2M app client ID with read:users scope
 *   AUTH0_MANAGEMENT_CLIENT_SECRET — M2M app client secret
 *   AUTH0_DOMAIN                  — Already set (shared with auth flow)
 */
class Auth0ManagementService {
  private client: ManagementClient | null = null;

  private getClient(): ManagementClient {
    if (this.client) return this.client;

    const domain = process.env.AUTH0_DOMAIN;
    const clientId = process.env.AUTH0_MANAGEMENT_CLIENT_ID;
    const clientSecret = process.env.AUTH0_MANAGEMENT_CLIENT_SECRET;

    if (!domain || !clientId || !clientSecret) {
      throw new Error(
        'Auth0 Management API not configured. Set AUTH0_MANAGEMENT_CLIENT_ID and AUTH0_MANAGEMENT_CLIENT_SECRET.'
      );
    }

    this.client = new ManagementClient({
      domain,
      clientId,
      clientSecret,
    });

    return this.client;
  }

  /**
   * Reads app_metadata.role for the given Auth0 user ID.
   * Returns 'admin' | 'user' — never throws, logs and returns 'user' on failure.
   *
   * @param auth0UserId  e.g. "auth0|abc123"
   */
  async getRoleFromAppMetadata(auth0UserId: string): Promise<'admin' | 'user'> {
    try {
      const mgmt = this.getClient();
      const user = await (mgmt as any).getUser({ id: auth0UserId });
      const role = user?.app_metadata?.role;

      if (role === 'admin') {
        logger.debug('Auth0 app_metadata.role=admin for user', {
          userId: auth0UserId.substring(0, 10) + '...',
        });
        return 'admin';
      }

      return 'user';
    } catch (error: any) {
      // Non-blocking: if Management API is not configured or call fails, default to 'user'
      if (error.message?.includes('not configured')) {
        logger.warn('Auth0 Management API not configured — skipping role sync, defaulting to user');
      } else {
        logger.warn('Failed to read app_metadata.role from Auth0 — defaulting to user', {
          error: error.message,
        });
      }
      return 'user';
    }
  }
}

export const auth0ManagementService = new Auth0ManagementService();
