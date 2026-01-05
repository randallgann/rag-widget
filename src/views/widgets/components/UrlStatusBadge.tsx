import React from 'react';
import { Badge } from '../../../components/badge';

interface UrlStatusBadgeProps {
  status: 'pending' | 'processing' | 'completed' | 'failed';
  progress?: number;
  stage?: string;
}

/**
 * Badge component for displaying URL processing status
 */
export const UrlStatusBadge: React.FC<UrlStatusBadgeProps> = ({ status, progress, stage }) => {
  const getColor = (): 'yellow' | 'blue' | 'green' | 'red' => {
    switch (status) {
      case 'pending':
        return 'yellow';
      case 'processing':
        return 'blue';
      case 'completed':
        return 'green';
      case 'failed':
        return 'red';
      default:
        return 'yellow';
    }
  };

  const getLabel = (): string => {
    if (status === 'processing' && progress !== undefined) {
      const stageLabel = stage ? ` - ${stage}` : '';
      return `${Math.round(progress)}%${stageLabel}`;
    }
    return status.charAt(0).toUpperCase() + status.slice(1);
  };

  return (
    <Badge color={getColor()}>
      {getLabel()}
    </Badge>
  );
};

export default UrlStatusBadge;
