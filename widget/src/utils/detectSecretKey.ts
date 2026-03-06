/**
 * Detects whether an API key looks like a secret/private key
 * and warns developers via console if so.
 *
 * Secret keys should never be used in client-side code.
 * Only public/publishable keys should be embedded in widgets.
 */

const SECRET_PATTERNS: RegExp[] = [
  /^sk[-_]/i,           // OpenAI-style secret keys
  /^secret[-_]/i,       // Generic secret keys
  /^key[-_]/i,          // Generic key prefixes
  /^rk[-_]live/i,       // Stripe live keys
  /^[a-f0-9]{40,}$/i,   // 40+ hex chars (SHA-like tokens)
  /^ghp_/i,             // GitHub personal tokens
  /^Bearer\s/i,         // Bearer tokens
];

let hasWarned = false;

/**
 * Warns once per page load if the provided API key matches
 * common secret key patterns.
 */
export function warnIfSecretKey(apiKey: string): void {
  if (hasWarned) return;
  if (!apiKey) return;

  const isSecret = SECRET_PATTERNS.some(pattern => pattern.test(apiKey));
  if (isSecret) {
    hasWarned = true;
    console.warn(
      '[ChatWidget] The API key you provided appears to be a secret token. ' +
      'Secret keys should never be used in client-side code. ' +
      'Use a public/publishable key instead.'
    );
  }
}
