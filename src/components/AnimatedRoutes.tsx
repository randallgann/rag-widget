import React from 'react';
import { useLocation } from 'react-router-dom';
import { AnimatePresence, motion } from 'framer-motion';

interface AnimatedRoutesProps {
  children: React.ReactNode;
}

const pageVariants = {
  initial: {
    opacity: 0,
  },
  animate: {
    opacity: 1,
  },
  exit: {
    opacity: 0,
  },
};

const pageTransition = {
  type: 'tween' as const,
  ease: 'easeInOut' as const,
  duration: 0.15,
};

/**
 * Each wrapper renders its child with the location it was keyed on (Issue #30). Without that, the
 * child Switch reads the live location, so the EXITING wrapper renders the new route during its
 * exit. A lazy route's motion fallback (PageLoader) then mounts inside a non-present tree, its
 * presence entry never completes, AnimatePresence never swaps, and the page is left at opacity 0.
 *
 * Known residual (out of scope): if the outgoing page itself mounts a new motion element during its
 * own exit (e.g. Dashboard switching to its PageLoader in that 150 ms window), the same stall can occur.
 */
export const AnimatedRoutes: React.FC<AnimatedRoutesProps> = ({ children }) => {
  const location = useLocation();
  const pinned = React.isValidElement<{ location?: ReturnType<typeof useLocation> }>(children)
    ? React.cloneElement(children, { location })
    : children;

  return (
    <AnimatePresence mode="wait">
      <motion.div
        key={location.pathname}
        data-route={location.pathname}
        initial="initial"
        animate="animate"
        exit="exit"
        variants={pageVariants}
        transition={pageTransition}
      >
        {pinned}
      </motion.div>
    </AnimatePresence>
  );
};

export default AnimatedRoutes;
