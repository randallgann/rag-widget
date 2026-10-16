/**
 * Shared shapes and helpers for the two views that manage programmatic /v1 keys
 * (llm_live_...): the per-widget ProgrammaticApiKeys (channel-scoped, query+read) and
 * the account page's DeveloperApiKeys (all channels, query+read+write). One definition
 * so the two views cannot drift.
 */

/** A key as GET /api/keys returns it (masked; the full key is only ever shown at creation). */
export interface ProgrammaticKeyData {
  id: string;
  name: string;
  keyPrefix: string;
  scopes: string[];
  allChannels: boolean;
  channels: Array<{ id: string; name: string }>;
  isActive: boolean;
  lastUsedAt: string | null;
  createdAt: string;
}

export const formatDate = (dateString: string | null): string => {
  if (!dateString) return 'Never';
  try {
    return new Date(dateString).toLocaleDateString();
  } catch {
    return 'Unknown';
  }
};
