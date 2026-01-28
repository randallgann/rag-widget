import React from 'react';
import { motion } from 'framer-motion';

interface PageLoaderProps {
  message?: string;
  className?: string;
}

export const PageLoader: React.FC<PageLoaderProps> = ({
  message = 'Loading...',
  className = ''
}) => {
  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.15 }}
      className={`flex flex-col items-center justify-center min-h-[400px] p-8 ${className}`}
      role="status"
      aria-live="polite"
      aria-label={message}
    >
      <div className="relative">
        {/* Outer ring - static background */}
        <div className="w-12 h-12 rounded-full border-4 border-zinc-200 dark:border-zinc-700" />
        {/* Spinning arc - animated foreground */}
        <div className="absolute top-0 left-0 w-12 h-12 rounded-full border-4 border-transparent border-t-blue-600 dark:border-t-blue-400 animate-spin" />
      </div>
      <p className="mt-4 text-sm text-zinc-600 dark:text-zinc-400">
        {message}
      </p>
      {/* Screen reader announcement */}
      <span className="sr-only">{message}</span>
    </motion.div>
  );
};

export default PageLoader;
