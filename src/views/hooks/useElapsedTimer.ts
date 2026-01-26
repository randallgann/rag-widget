import { useRef, useEffect, useState, useCallback } from 'react';

interface UseElapsedTimerReturn {
  elapsedMs: number;
  start: () => void;
  stop: () => number;
  reset: () => void;
  isRunning: boolean;
}

/**
 * Custom hook for tracking elapsed time with millisecond precision.
 * Uses requestAnimationFrame for performant updates without excessive re-renders.
 *
 * Usage:
 * ```tsx
 * const { elapsedMs, start, stop, reset, isRunning } = useElapsedTimer();
 *
 * // Start timer when sending message
 * start();
 *
 * // Stop timer when response complete, returns final elapsed time
 * const finalTime = stop();
 *
 * // Reset timer for new message
 * reset();
 * ```
 */
export function useElapsedTimer(): UseElapsedTimerReturn {
  const startTimeRef = useRef<number | null>(null);
  const rafIdRef = useRef<number | null>(null);
  const elapsedRef = useRef<number>(0);

  const [elapsedMs, setElapsedMs] = useState<number>(0);
  const [isRunning, setIsRunning] = useState<boolean>(false);

  const animate = useCallback(() => {
    if (startTimeRef.current !== null) {
      elapsedRef.current = performance.now() - startTimeRef.current;
      setElapsedMs(Math.floor(elapsedRef.current));
      rafIdRef.current = requestAnimationFrame(animate);
    }
  }, []);

  const start = useCallback(() => {
    if (startTimeRef.current === null) {
      startTimeRef.current = performance.now();
      setIsRunning(true);
      rafIdRef.current = requestAnimationFrame(animate);
    }
  }, [animate]);

  const stop = useCallback((): number => {
    if (rafIdRef.current !== null) {
      cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
    }
    const finalElapsed = elapsedRef.current;
    setIsRunning(false);
    return finalElapsed;
  }, []);

  const reset = useCallback(() => {
    stop();
    startTimeRef.current = null;
    elapsedRef.current = 0;
    setElapsedMs(0);
  }, [stop]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      if (rafIdRef.current !== null) {
        cancelAnimationFrame(rafIdRef.current);
      }
    };
  }, []);

  return { elapsedMs, start, stop, reset, isRunning };
}
