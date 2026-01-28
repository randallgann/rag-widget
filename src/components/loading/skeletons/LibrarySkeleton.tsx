import React from 'react';

export const LibrarySkeleton: React.FC = () => {
  return (
    <div className="p-8 animate-pulse" role="status" aria-label="Loading library">
      {/* Page header skeleton */}
      <div className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="h-8 bg-zinc-200 dark:bg-zinc-700 rounded w-32" />
        <div className="flex gap-2">
          <div className="h-10 bg-zinc-200 dark:bg-zinc-700 rounded w-28" />
          <div className="h-10 bg-zinc-200 dark:bg-zinc-700 rounded w-28" />
        </div>
      </div>

      {/* Tabs skeleton */}
      <div className="mb-6 flex gap-4 border-b border-zinc-200 dark:border-zinc-700 pb-2">
        <div className="h-6 bg-zinc-200 dark:bg-zinc-700 rounded w-20" />
        <div className="h-6 bg-zinc-200 dark:bg-zinc-700 rounded w-20" />
        <div className="h-6 bg-zinc-200 dark:bg-zinc-700 rounded w-20" />
      </div>

      {/* Content cards grid skeleton */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
        {[1, 2, 3, 4, 5, 6].map((i) => (
          <div
            key={i}
            className="rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 p-4"
            style={{ opacity: 1 - (i * 0.1) }}
          >
            {/* Thumbnail placeholder */}
            <div className="h-32 bg-zinc-200 dark:bg-zinc-700 rounded mb-4" />
            {/* Title */}
            <div className="h-5 bg-zinc-200 dark:bg-zinc-700 rounded w-3/4 mb-2" />
            {/* Description */}
            <div className="h-4 bg-zinc-200 dark:bg-zinc-700 rounded w-full mb-2" />
            <div className="h-4 bg-zinc-200 dark:bg-zinc-700 rounded w-2/3 mb-4" />
            {/* Actions */}
            <div className="flex gap-2">
              <div className="h-8 bg-zinc-200 dark:bg-zinc-700 rounded w-16" />
              <div className="h-8 bg-zinc-200 dark:bg-zinc-700 rounded w-16" />
            </div>
          </div>
        ))}
      </div>

      <span className="sr-only">Loading library content...</span>
    </div>
  );
};

export default LibrarySkeleton;
