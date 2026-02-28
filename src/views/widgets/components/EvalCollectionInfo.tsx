import React, { useState, useEffect } from 'react';
import { createLogger } from '../../../utils/logger';
import { InformationCircleIcon } from '@heroicons/react/16/solid';

const logger = createLogger('EVAL_COLLECTION_INFO');

interface CollectionInfo {
  documentCount: number;
  lastModified: string | null;
}

interface EvalCollectionInfoProps {
  widgetId: string;
  authenticatedFetch: (url: string, options?: RequestInit) => Promise<Response>;
}

export const EvalCollectionInfo: React.FC<EvalCollectionInfoProps> = ({ widgetId, authenticatedFetch }) => {
  const [collectionInfo, setCollectionInfo] = useState<CollectionInfo | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  useEffect(() => {
    const fetchCollectionInfo = async () => {
      try {
        setIsLoading(true);
        const response = await authenticatedFetch(`/api/widgets/${widgetId}/eval/collection-info`);
        if (!response.ok) {
          throw new Error('Failed to fetch collection info');
        }
        const data = await response.json();
        setCollectionInfo(data.data || null);
      } catch (err: any) {
        logger.warn('Error fetching collection info', err);
      } finally {
        setIsLoading(false);
      }
    };

    fetchCollectionInfo();
  }, [widgetId, authenticatedFetch]);

  if (isLoading || !collectionInfo) {
    return null;
  }

  return (
    <div className="flex items-center gap-3 px-4 py-2.5 bg-gray-50 dark:bg-zinc-800 rounded-lg">
      <InformationCircleIcon className="h-4 w-4 text-gray-400 dark:text-zinc-500 flex-shrink-0" />
      <div className="flex items-center gap-4 text-sm text-gray-600 dark:text-zinc-400">
        <span>Collection: {collectionInfo.documentCount} documents</span>
        {collectionInfo.lastModified && (
          <span>
            Last updated: {new Date(collectionInfo.lastModified).toLocaleDateString(undefined, {
              year: 'numeric',
              month: 'short',
              day: 'numeric',
            })}
          </span>
        )}
      </div>
    </div>
  );
};

export default EvalCollectionInfo;
