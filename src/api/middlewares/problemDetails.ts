import { Request, Response, NextFunction } from 'express';
import crypto from 'crypto';
import { logger } from '../../config/logger';
import { microsToUsdCents, microsToUsdString } from '../../services/pricing/pricingService';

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
  /** RFC 9457 extension members, rendered alongside the standard fields. */
  public extensions?: Record<string, unknown>;

  constructor(options: {
    status: number;
    title: string;
    detail?: string;
    typeSlug?: string;
    errors?: ProblemFieldError[];
    retryAfterSeconds?: number;
    extensions?: Record<string, unknown>;
  }) {
    super(options.detail || options.title);
    this.name = 'ProblemError';
    this.status = options.status;
    this.title = options.title;
    this.detail = options.detail;
    this.typeSlug = options.typeSlug || 'about:blank';
    this.errors = options.errors;
    this.retryAfterSeconds = options.retryAfterSeconds;
    this.extensions = options.extensions;
  }
}

export const problems = {
  badRequest: (detail: string, errors?: ProblemFieldError[]) =>
    new ProblemError({ status: 400, title: 'Validation failed', detail, typeSlug: 'validation', errors }),
  unauthorized: (detail: string) =>
    new ProblemError({ status: 401, title: 'Unauthorized', detail, typeSlug: 'unauthorized' }),
  /**
   * The wallet cannot cover the charge (Issue #34 D1). "This costs $X.XX; your balance is $Y.YY."
   * with exact price_usd / balance_usd. requiredUsdMicros is null when the price is not known yet
   * (the coarse pre-gate on an ingest route), and the detail then only states the balance.
   */
  insufficientBalance: (
    amounts: { requiredUsdMicros: number | null; balanceUsdMicros: number; paymentRequired?: boolean },
    extensions?: Record<string, unknown>
  ) => {
    const balance = `$${microsToUsdCents(amounts.balanceUsdMicros, 'down')}`;
    const detail = amounts.paymentRequired
      ? `Your account needs a top-up before it can be charged; your balance is ${balance}.`
      : amounts.requiredUsdMicros === null
        ? `Your balance is ${balance}; top up to continue.`
        : `This costs $${microsToUsdCents(amounts.requiredUsdMicros, 'up')}; your balance is ${balance}.`;
    return new ProblemError({
      status: 402,
      title: 'Insufficient balance',
      detail,
      typeSlug: 'insufficient-balance',
      extensions: {
        ...(amounts.requiredUsdMicros !== null && { price_usd: microsToUsdString(amounts.requiredUsdMicros) }),
        balance_usd: microsToUsdString(amounts.balanceUsdMicros),
        ...extensions
      }
    });
  },
  /** A per-key period cap (set by the key owner, in $) would be exceeded. Not a wallet problem. */
  spendCapExceeded: (detail: string, extensions?: Record<string, unknown>) =>
    new ProblemError({ status: 402, title: 'Spend cap exceeded', detail, typeSlug: 'spend-cap-exceeded', extensions }),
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

// Correlation ids must be log-safe: bounded length, no control characters
const REQUEST_ID_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;

/**
 * Assigns a per-request identifier used as the problem `instance` for
 * correlation with logs/traces. Honors an incoming X-Request-Id (the APISIX
 * request-id plugin sets one at the gateway, M3) when it is well-formed, so
 * one id follows a request from the gateway access log through to the app;
 * otherwise generates one. Echoed back so clients can report it.
 */
export const requestId = (req: Request, res: Response, next: NextFunction) => {
  const incoming = req.header('X-Request-Id');
  res.locals.requestId = incoming && REQUEST_ID_PATTERN.test(incoming)
    ? incoming
    : `req_${crypto.randomBytes(6).toString('hex')}`;
  res.setHeader('X-Request-Id', res.locals.requestId);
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
      // Extensions first so they can never overwrite a standard member.
      ...(problem.extensions || {}),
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
  const rid = res.locals.requestId ? ` [${res.locals.requestId}]` : '';
  if (err instanceof ProblemError) {
    if (err.status >= 500) {
      logger.error(`${req.method} ${req.path}${rid} - ${err.message}\n${err.stack}`);
    } else {
      logger.warn(`${req.method} ${req.path}${rid} - ${err.status} ${err.message}`);
    }
    sendProblem(res, err);
    return;
  }

  logger.error(`${req.method} ${req.path}${rid} - ${err.message}\n${err.stack}`);
  sendProblem(res, new ProblemError({
    status: 500,
    title: 'Internal server error',
    detail: 'Something went wrong',
    typeSlug: 'internal'
  }));
};
