import { Request, Response, NextFunction } from 'express';
import crypto from 'crypto';
import { logger } from '../../config/logger';

const PROBLEM_TYPE_BASE = 'https://api.llmexpert.io/errors';

export interface ProblemFieldError {
  field: string;
  message: string;
}

/**
 * RFC 9457 problem details error for the /v1 programmatic API (G4).
 * The /api dashboard surface keeps its existing { status, message } shape;
 * /v1 responses use application/problem+json exclusively.
 */
export class ProblemError extends Error {
  public status: number;
  public title: string;
  public detail?: string;
  public typeSlug: string;
  public errors?: ProblemFieldError[];
  public retryAfterSeconds?: number;

  constructor(options: {
    status: number;
    title: string;
    detail?: string;
    typeSlug?: string;
    errors?: ProblemFieldError[];
    retryAfterSeconds?: number;
  }) {
    super(options.detail || options.title);
    this.name = 'ProblemError';
    this.status = options.status;
    this.title = options.title;
    this.detail = options.detail;
    this.typeSlug = options.typeSlug || 'about:blank';
    this.errors = options.errors;
    this.retryAfterSeconds = options.retryAfterSeconds;
  }
}

export const problems = {
  badRequest: (detail: string, errors?: ProblemFieldError[]) =>
    new ProblemError({ status: 400, title: 'Validation failed', detail, typeSlug: 'validation', errors }),
  unauthorized: (detail: string) =>
    new ProblemError({ status: 401, title: 'Unauthorized', detail, typeSlug: 'unauthorized' }),
  paymentRequired: (detail: string) =>
    new ProblemError({ status: 402, title: 'Spend cap exceeded', detail, typeSlug: 'spend-cap-exceeded' }),
  forbidden: (detail: string) =>
    new ProblemError({ status: 403, title: 'Forbidden', detail, typeSlug: 'forbidden' }),
  notFound: (detail: string) =>
    new ProblemError({ status: 404, title: 'Not found', detail, typeSlug: 'not-found' }),
  conflict: (detail: string) =>
    new ProblemError({ status: 409, title: 'Conflict', detail, typeSlug: 'conflict' }),
  rateLimited: (detail: string, retryAfterSeconds: number) =>
    new ProblemError({ status: 429, title: 'Too many requests', detail, typeSlug: 'rate-limited', retryAfterSeconds }),
  notImplemented: (detail: string) =>
    new ProblemError({ status: 501, title: 'Not implemented', detail, typeSlug: 'not-implemented' }),
};

/**
 * Assigns a per-request identifier used as the problem `instance` for
 * correlation with logs/traces.
 */
export const requestId = (req: Request, res: Response, next: NextFunction) => {
  res.locals.requestId = `req_${crypto.randomBytes(6).toString('hex')}`;
  next();
};

const problemTypeUri = (slug: string): string =>
  slug === 'about:blank' ? 'about:blank' : `${PROBLEM_TYPE_BASE}/${slug}`;

export const sendProblem = (res: Response, problem: ProblemError): void => {
  if (problem.retryAfterSeconds !== undefined) {
    res.setHeader('Retry-After', String(problem.retryAfterSeconds));
  }
  res.status(problem.status)
    .type('application/problem+json')
    .json({
      type: problemTypeUri(problem.typeSlug),
      title: problem.title,
      status: problem.status,
      ...(problem.detail && { detail: problem.detail }),
      ...(res.locals.requestId && { instance: res.locals.requestId }),
      ...(problem.errors && { errors: problem.errors })
    });
};

/**
 * Router-level error handler for /v1: renders every error as
 * application/problem+json (RFC 9457). Mount last on the v1 router.
 */
export const problemErrorHandler = (
  err: Error | ProblemError,
  req: Request,
  res: Response,
  _next: NextFunction // Required for Express to recognize as error handler
) => {
  if (err instanceof ProblemError) {
    if (err.status >= 500) {
      logger.error(`${req.method} ${req.path} - ${err.message}\n${err.stack}`);
    } else {
      logger.warn(`${req.method} ${req.path} - ${err.status} ${err.message}`);
    }
    sendProblem(res, err);
    return;
  }

  logger.error(`${req.method} ${req.path} - ${err.message}\n${err.stack}`);
  sendProblem(res, new ProblemError({
    status: 500,
    title: 'Internal server error',
    detail: 'Something went wrong',
    typeSlug: 'internal'
  }));
};
