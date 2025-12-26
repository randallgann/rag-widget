import { describe, it, expect, beforeEach } from '@jest/globals';
import express, { Request, Response } from 'express';
import request from 'supertest';
import { tokenUsageLimiter } from '../../../../src/api/middlewares/rateLimiter';

describe('rateLimiter middleware', () => {
  describe('tokenUsageLimiter', () => {
    let app: express.Application;

    beforeEach(() => {
      // Create a fresh app for each test to reset rate limit counters
      app = express();
      app.use(express.json());

      // Mock auth middleware to set user
      app.use((req: Request, _res: Response, next: () => void) => {
        req.user = { userId: 'test-user-123', email: 'test@example.com' };
        next();
      });

      // Apply rate limiter to test route
      app.post('/test', tokenUsageLimiter, (_req: Request, res: Response) => {
        res.json({ success: true });
      });
    });

    it('should allow requests within the rate limit', async () => {
      const response = await request(app)
        .post('/test')
        .send({});

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
    });

    it('should include rate limit headers in response', async () => {
      const response = await request(app)
        .post('/test')
        .send({});

      expect(response.headers['ratelimit-limit']).toBeDefined();
      expect(response.headers['ratelimit-remaining']).toBeDefined();
      expect(response.headers['ratelimit-reset']).toBeDefined();
    });

    it('should decrement remaining count with each request', async () => {
      const response1 = await request(app)
        .post('/test')
        .send({});

      const remaining1 = parseInt(response1.headers['ratelimit-remaining'], 10);

      const response2 = await request(app)
        .post('/test')
        .send({});

      const remaining2 = parseInt(response2.headers['ratelimit-remaining'], 10);

      expect(remaining2).toBe(remaining1 - 1);
    });

    it('should block requests after exceeding rate limit', async () => {
      // Make 10 requests (the limit)
      for (let i = 0; i < 10; i++) {
        await request(app)
          .post('/test')
          .send({});
      }

      // 11th request should be blocked
      const response = await request(app)
        .post('/test')
        .send({});

      expect(response.status).toBe(429);
      expect(response.text).toContain('Too many token reconciliation requests');
    });

    it('should rate limit per user, not globally', async () => {
      // Create app with different users
      const multiUserApp = express();
      multiUserApp.use(express.json());

      // Route with user1
      multiUserApp.post('/test/user1', (req: Request, _res: Response, next: () => void) => {
        req.user = { userId: 'user-1', email: 'user1@example.com' };
        next();
      }, tokenUsageLimiter, (_req: Request, res: Response) => {
        res.json({ success: true });
      });

      // Route with user2
      multiUserApp.post('/test/user2', (req: Request, _res: Response, next: () => void) => {
        req.user = { userId: 'user-2', email: 'user2@example.com' };
        next();
      }, tokenUsageLimiter, (_req: Request, res: Response) => {
        res.json({ success: true });
      });

      // Exhaust limit for user1
      for (let i = 0; i < 10; i++) {
        await request(multiUserApp)
          .post('/test/user1')
          .send({});
      }

      // user1 should be blocked
      const user1Response = await request(multiUserApp)
        .post('/test/user1')
        .send({});
      expect(user1Response.status).toBe(429);

      // user2 should still be able to make requests
      const user2Response = await request(multiUserApp)
        .post('/test/user2')
        .send({});
      expect(user2Response.status).toBe(200);
    });

    it('should use IP address when user is not authenticated', async () => {
      const noAuthApp = express();
      noAuthApp.use(express.json());

      // No user set - simulates unauthenticated request
      noAuthApp.post('/test', tokenUsageLimiter, (_req: Request, res: Response) => {
        res.json({ success: true });
      });

      const response = await request(noAuthApp)
        .post('/test')
        .send({});

      // Should still work (falls back to IP)
      expect(response.status).toBe(200);
    });
  });
});
