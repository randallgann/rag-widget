import React from 'react';
import { TableSkeleton } from './TableSkeleton';

export const ChannelsSkeleton: React.FC = () => {
  return (
    <div className="p-8" role="status" aria-label="Loading channels">
      <TableSkeleton rows={4} columns={5} />
      <span className="sr-only">Loading channels...</span>
    </div>
  );
};

export default ChannelsSkeleton;
