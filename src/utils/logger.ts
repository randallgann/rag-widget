/**
 * Logger utility factory function.
 *
 * Creates a context-aware logger that prefixes all messages with the context name.
 * Works in both browser (frontend) and Node.js (backend) environments.
 *
 * Usage:
 * ```typescript
 * import { createLogger } from '../../utils/logger';
 * const logger = createLogger('CHAT');
 * logger.debug('Message sent', { messageId: '123' });
 * // Output: [CHAT DEBUG] Message sent { messageId: '123' }
 * ```
 */

// Private alias so Terser's pure_funcs: ['console.log'] won't strip logger output.
// Uses indirect reference (_c.log) so Terser doesn't recognise it as console.log().
const _c = console;
const _log = (...args: unknown[]) => _c.log(...args);

export interface Logger {
  debug: (message: string, data?: any) => void;
  info: (message: string, data?: any) => void;
  warn: (message: string, data?: any) => void;
  error: (message: string, data?: any) => void;
}

/**
 * Options for creating a logger instance.
 */
export interface CreateLoggerOptions {
  /**
   * Whether to always log debug messages regardless of environment.
   * Default: false (debug messages suppressed in production)
   */
  alwaysLogDebug?: boolean;
}

/**
 * Runtime verbose-logging flag, controlled by /api/config showDebug.
 * Defaults to false so production stays quiet until config explicitly enables it.
 */
let _verboseLogging: boolean = false;

/**
 * Set verbose logging at runtime. Called from App.tsx after /api/config responds.
 */
export const setVerboseLogging = (verbose: boolean): void => {
  _verboseLogging = verbose;
};

/**
 * Determines if verbose logs (debug/info) should be suppressed.
 * - Node.js backend: uses real process.env.NODE_ENV
 * - Browser: uses runtime flag from /api/config showDebug
 */
const shouldSuppressVerbose = (): boolean => {
  if (typeof window === 'undefined') {
    // Node.js backend: use real NODE_ENV
    return process.env.NODE_ENV === 'production';
  }
  // Browser: use runtime flag from /api/config
  return !_verboseLogging;
};

/**
 * Creates a logger instance with the given context prefix.
 *
 * @param context - The context name to prefix all log messages (e.g., 'CHAT', 'AUTH')
 * @param options - Optional configuration for the logger
 * @returns A logger instance with debug, info, warn, and error methods
 *
 * @example
 * // Basic usage
 * const logger = createLogger('CHAT');
 * logger.info('Connection established');
 * // Output: [CHAT INFO] Connection established
 *
 * @example
 * // With data
 * const logger = createLogger('AUTH');
 * logger.debug('Token validated', { userId: '123' });
 * // Output: [AUTH DEBUG] Token validated { userId: '123' }
 *
 * @example
 * // Always log debug (useful for troubleshooting)
 * const logger = createLogger('CHAT', { alwaysLogDebug: true });
 */
export const createLogger = (context: string, options: CreateLoggerOptions = {}): Logger => {
  const { alwaysLogDebug = false } = options;

  return {
    debug: (message: string, data?: any) => {
      if (alwaysLogDebug || !shouldSuppressVerbose()) {
        _log(`[${context} DEBUG] ${message}`, data || '');
      }
    },
    info: (message: string, data?: any) => {
      if (!shouldSuppressVerbose()) {
        _log(`[${context} INFO] ${message}`, data || '');
      }
    },
    warn: (message: string, data?: any) => {
      console.warn(`[${context} WARN] ${message}`, data || '');
    },
    error: (message: string, data?: any) => {
      console.error(`[${context} ERROR] ${message}`, data || '');
    }
  };
};

/**
 * Default logger instance for general use.
 * Use createLogger() for context-specific logging.
 */
export const defaultLogger = createLogger('APP');
