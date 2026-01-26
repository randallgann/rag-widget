import React from 'react';

interface MessageTimerProps {
  elapsedMs: number;
  isRunning: boolean;
  isError?: boolean;
}

/**
 * Displays elapsed time for a chat message response.
 * Shows a live counter while waiting for response, and final time when complete.
 *
 * Visual states:
 * - Running: Gray text, no icon
 * - Complete: Green text with checkmark
 * - Error: Red text with X icon
 */
export const MessageTimer: React.FC<MessageTimerProps> = ({
  elapsedMs,
  isRunning,
  isError = false
}) => {
  const formatTime = (ms: number): string => {
    if (ms < 1000) {
      return `${ms}ms`;
    }
    if (ms < 10000) {
      return `${(ms / 1000).toFixed(2)}s`;
    }
    return `${(ms / 1000).toFixed(1)}s`;
  };

  const getStatusIcon = () => {
    if (isError) return '✗';
    if (!isRunning && elapsedMs > 0) return '✓';
    return '';
  };

  const getStatusColor = () => {
    if (isError) return '#e74c3c';
    if (!isRunning && elapsedMs > 0) return '#27ae60';
    return '#7f8c8d';
  };

  // Don't render if no time tracked yet
  if (elapsedMs === 0 && !isRunning) {
    return null;
  }

  return (
    <span
      className={`message-timer ${isRunning ? 'running' : 'complete'} ${isError ? 'error' : ''}`}
      style={{
        fontSize: '11px',
        color: getStatusColor(),
        marginLeft: '8px',
        fontFamily: 'ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace',
        fontWeight: 500,
        opacity: isRunning ? 0.8 : 1,
        transition: 'opacity 0.2s ease'
      }}
      title={isRunning ? 'Waiting for response...' : `Response time: ${formatTime(elapsedMs)}`}
    >
      {getStatusIcon()} {formatTime(elapsedMs)}
    </span>
  );
};

export default MessageTimer;
