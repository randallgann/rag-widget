import { useEffect, useRef } from 'react';
import type { RefObject } from 'react';

export function useSwipeDismiss(
  headerRef: RefObject<HTMLElement>,
  onDismiss: () => void,
  threshold = 80
) {
  const startY = useRef(0);

  useEffect(() => {
    const header = headerRef.current;
    if (!header) return;

    const onTouchStart = (e: TouchEvent) => {
      startY.current = e.touches[0].clientY;
    };
    const onTouchEnd = (e: TouchEvent) => {
      const deltaY = e.changedTouches[0].clientY - startY.current;
      if (deltaY > threshold) onDismiss();
    };

    header.addEventListener('touchstart', onTouchStart, { passive: true });
    header.addEventListener('touchend', onTouchEnd, { passive: true });
    return () => {
      header.removeEventListener('touchstart', onTouchStart);
      header.removeEventListener('touchend', onTouchEnd);
    };
  }, [headerRef, onDismiss, threshold]);
}
