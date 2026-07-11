import React, { useState, useEffect } from 'react';
import { createLogger } from '../../../utils/logger';
import { Text } from '../../../components/text';
import { SystemDescriptionSettings } from '../../../components/system-description-settings';

/**
 * Persona editor scoped to a CHANNEL's real /v1 targeting key.
 *
 * The raw SystemDescriptionSettings keys persona on whatever contextId it's
 * handed (the widget detail Settings tab passes the widget slug). But /v1/chat
 * resolves persona against (channel.userId, getContextId(channel)) — folder
 * slug or channel id — so persona edited under the widget slug silently never
 * applies to /v1 answers.
 *
 * This wrapper first resolves the authoritative (userId, contextId) from the
 * backend (GET /api/channels/:id/persona-context — the same resolution the /v1
 * path uses), then renders SystemDescriptionSettings against THAT key, so edits
 * land where answers are actually resolved.
 */

interface ChannelPersonaSettingsProps {
  channelId: string;
  authenticatedFetch: (url: string, options?: RequestInit) => Promise<Response>;
  userName?: string;
}

const logger = createLogger('CHANNEL_PERSONA');

const ChannelPersonaSettings: React.FC<ChannelPersonaSettingsProps> = ({ channelId, authenticatedFetch, userName }) => {
  const [target, setTarget] = useState<{ contextId: string; userId: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const resolve = async () => {
      try {
        setError(null);
        const response = await authenticatedFetch(`/api/channels/${channelId}/persona-context`);
        if (!response.ok) {
          throw new Error('Failed to resolve the channel persona context');
        }
        const data = await response.json();
        if (!cancelled) setTarget(data.data);
      } catch (err: any) {
        logger.error('Error resolving channel persona context', err);
        if (!cancelled) setError(err.message || 'Failed to resolve the channel persona context');
      }
    };
    resolve();
    return () => { cancelled = true; };
  }, [channelId]);

  if (error) {
    return (
      <div className="p-4 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg">
        <Text className="text-red-700 dark:text-red-400">{error}</Text>
      </div>
    );
  }

  if (!target) {
    return (
      <div className="bg-white dark:bg-zinc-900 rounded-lg border border-zinc-200 dark:border-zinc-700 p-6">
        <div className="animate-pulse">
          <div className="h-4 bg-zinc-200 dark:bg-zinc-700 rounded w-1/4 mb-4"></div>
          <div className="h-32 bg-zinc-200 dark:bg-zinc-700 rounded"></div>
        </div>
      </div>
    );
  }

  // Render against the channel's real /v1 key: contextId + the channel owner's
  // userId (sent as X-User-Id), matching how /v1/chat resolves persona.
  return (
    <SystemDescriptionSettings
      contextId={target.contextId}
      authenticatedFetch={authenticatedFetch}
      userId={target.userId}
      userName={userName}
    />
  );
};

export default ChannelPersonaSettings;
