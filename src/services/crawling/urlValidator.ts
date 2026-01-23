/**
 * URL Validation Utility
 * Validates and normalizes URLs for the crawling feature
 */

/**
 * URL validation result
 */
export interface UrlValidationResult {
  isValid: boolean;
  normalizedUrl: string | null;
  errors: string[];
}

// Blocked domains for security
const BLOCKED_DOMAINS = [
  'localhost',
  '127.0.0.1',
  '0.0.0.0',
  '::1',
  '10.',
  '172.16.',
  '172.17.',
  '172.18.',
  '172.19.',
  '172.20.',
  '172.21.',
  '172.22.',
  '172.23.',
  '172.24.',
  '172.25.',
  '172.26.',
  '172.27.',
  '172.28.',
  '172.29.',
  '172.30.',
  '172.31.',
  '192.168.',
];

// Allowed protocols
const ALLOWED_PROTOCOLS = ['http:', 'https:'];

// Maximum URL length
const MAX_URL_LENGTH = 2048;

/**
 * Validate and normalize a URL
 */
export function validateUrl(url: string): UrlValidationResult {
  const errors: string[] = [];

  // Check for empty URL
  if (!url || typeof url !== 'string') {
    return {
      isValid: false,
      normalizedUrl: null,
      errors: ['URL is required'],
    };
  }

  const trimmedUrl = url.trim();

  // Check URL length
  if (trimmedUrl.length > MAX_URL_LENGTH) {
    errors.push(`URL exceeds maximum length of ${MAX_URL_LENGTH} characters`);
  }

  // Try to parse the URL
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(trimmedUrl);
  } catch {
    return {
      isValid: false,
      normalizedUrl: null,
      errors: ['Invalid URL format'],
    };
  }

  // Check protocol
  if (!ALLOWED_PROTOCOLS.includes(parsedUrl.protocol)) {
    errors.push(`Invalid protocol: ${parsedUrl.protocol}. Only http and https are allowed`);
  }

  // Check for blocked domains (security)
  const hostname = parsedUrl.hostname.toLowerCase();
  for (const blocked of BLOCKED_DOMAINS) {
    if (hostname === blocked || hostname.startsWith(blocked)) {
      errors.push(`Domain not allowed: ${hostname}`);
      break;
    }
  }

  // Check for valid hostname
  if (!parsedUrl.hostname || parsedUrl.hostname.length === 0) {
    errors.push('URL must have a valid hostname');
  }

  // Return early if there are errors
  if (errors.length > 0) {
    return {
      isValid: false,
      normalizedUrl: null,
      errors,
    };
  }

  // Normalize the URL
  const normalizedUrl = normalizeUrl(parsedUrl);

  return {
    isValid: true,
    normalizedUrl,
    errors: [],
  };
}

/**
 * Normalize a URL for consistent storage and deduplication
 */
function normalizeUrl(parsedUrl: URL): string {
  // Force lowercase hostname
  const hostname = parsedUrl.hostname.toLowerCase();

  // Use https if http (upgrade)
  const protocol = 'https:';

  // Remove trailing slash from path (unless it's just "/")
  let pathname = parsedUrl.pathname;
  if (pathname.length > 1 && pathname.endsWith('/')) {
    pathname = pathname.slice(0, -1);
  }

  // Sort query parameters for consistent comparison
  const searchParams = new URLSearchParams(parsedUrl.searchParams);
  // Remove tracking parameters
  const trackingParams = [
    'utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term',
    'fbclid', 'gclid', 'ref', 'source', 'mc_cid', 'mc_eid',
  ];
  for (const param of trackingParams) {
    searchParams.delete(param);
  }

  // Sort remaining params
  const sortedParams = Array.from(searchParams.entries())
    .sort((a, b) => a[0].localeCompare(b[0]));
  const search = sortedParams.length > 0
    ? '?' + sortedParams.map(([k, v]) => `${k}=${v}`).join('&')
    : '';

  // Construct normalized URL (no hash/fragment)
  const port = parsedUrl.port && parsedUrl.port !== '443' && parsedUrl.port !== '80'
    ? `:${parsedUrl.port}`
    : '';

  return `${protocol}//${hostname}${port}${pathname}${search}`;
}

/**
 * Check if a URL is a duplicate of an existing normalized URL
 */
export function isDuplicateUrl(url: string, existingNormalizedUrls: string[]): boolean {
  const result = validateUrl(url);
  if (!result.isValid || !result.normalizedUrl) {
    return false;
  }
  return existingNormalizedUrls.includes(result.normalizedUrl);
}

/**
 * Extract domain from URL
 */
export function extractDomain(url: string): string | null {
  try {
    const parsedUrl = new URL(url);
    return parsedUrl.hostname.toLowerCase();
  } catch {
    return null;
  }
}

/**
 * Check if URL is likely to be a file download (PDF, etc.)
 */
export function isFileUrl(url: string): { isFile: boolean; extension: string | null } {
  try {
    const parsedUrl = new URL(url);
    const pathname = parsedUrl.pathname.toLowerCase();
    const fileExtensions = ['.pdf', '.doc', '.docx', '.txt', '.xls', '.xlsx', '.ppt', '.pptx'];

    for (const ext of fileExtensions) {
      if (pathname.endsWith(ext)) {
        return { isFile: true, extension: ext };
      }
    }
    return { isFile: false, extension: null };
  } catch {
    return { isFile: false, extension: null };
  }
}
