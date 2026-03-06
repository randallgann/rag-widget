import React from 'react';

interface CharacterCounterProps {
  current: number;
  max: number;
}

/**
 * Displays a character count indicator when the user's input
 * approaches the maximum allowed length (~90% threshold).
 * Turns red when the limit is reached.
 */
export const CharacterCounter: React.FC<CharacterCounterProps> = ({ current, max }) => {
  const threshold = Math.floor(max * 0.9);

  if (current < threshold) {
    return null;
  }

  const limitClass = current >= max ? 'rag-char-counter--limit' : '';

  return (
    <span className={`rag-char-counter ${limitClass}`}>
      {current}/{max}
    </span>
  );
};
