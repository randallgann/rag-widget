import React from 'react';

interface TableSkeletonProps {
  rows?: number;
  columns?: number;
  showHeader?: boolean;
  className?: string;
}

export const TableSkeleton: React.FC<TableSkeletonProps> = ({
  rows = 5,
  columns = 4,
  showHeader = true,
  className = ''
}) => {
  return (
    <div className={`animate-pulse ${className}`} role="status" aria-label="Loading table data">
      {/* Page header skeleton */}
      <div className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="h-8 bg-zinc-200 dark:bg-zinc-700 rounded w-48" />
        <div className="h-10 bg-zinc-200 dark:bg-zinc-700 rounded w-32" />
      </div>

      {/* Table skeleton */}
      <div className="rounded-lg border border-zinc-200 dark:border-zinc-700 overflow-hidden">
        {showHeader && (
          <div className="bg-zinc-50 dark:bg-zinc-800 border-b border-zinc-200 dark:border-zinc-700 px-4 py-3">
            <div className="flex gap-4">
              {Array.from({ length: columns }).map((_, i) => (
                <div
                  key={`header-${i}`}
                  className="h-4 bg-zinc-300 dark:bg-zinc-600 rounded"
                  style={{ width: `${100 / columns - 2}%` }}
                />
              ))}
            </div>
          </div>
        )}

        <div className="bg-white dark:bg-zinc-900">
          {Array.from({ length: rows }).map((_, rowIndex) => (
            <div
              key={`row-${rowIndex}`}
              className="flex gap-4 px-4 py-4 border-b border-zinc-100 dark:border-zinc-800 last:border-b-0"
            >
              {Array.from({ length: columns }).map((_, colIndex) => (
                <div
                  key={`cell-${rowIndex}-${colIndex}`}
                  className="h-4 bg-zinc-200 dark:bg-zinc-700 rounded"
                  style={{
                    width: colIndex === 0 ? '30%' : `${70 / (columns - 1)}%`,
                    opacity: 1 - (rowIndex * 0.1)
                  }}
                />
              ))}
            </div>
          ))}
        </div>
      </div>

      <span className="sr-only">Loading table data...</span>
    </div>
  );
};

export default TableSkeleton;
