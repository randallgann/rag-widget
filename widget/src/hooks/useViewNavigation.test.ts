import { describe, it, expect } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useViewNavigation } from './useViewNavigation';

describe('useViewNavigation', () => {
  describe('initial state', () => {
    it('should default to home view', () => {
      const { result } = renderHook(() => useViewNavigation());

      expect(result.current.currentView).toBe('home');
    });

    it('should accept initial view parameter', () => {
      const { result } = renderHook(() => useViewNavigation('chat'));

      expect(result.current.currentView).toBe('chat');
    });

    it('should have null previousView initially', () => {
      const { result } = renderHook(() => useViewNavigation());

      expect(result.current.previousView).toBeNull();
    });
  });

  describe('navigation', () => {
    it('should navigate to chat view', () => {
      const { result } = renderHook(() => useViewNavigation());

      act(() => {
        result.current.navigateToChat();
      });

      expect(result.current.currentView).toBe('chat');
      expect(result.current.previousView).toBe('home');
    });

    it('should navigate to home view', () => {
      const { result } = renderHook(() => useViewNavigation('chat'));

      act(() => {
        result.current.navigateToHome();
      });

      expect(result.current.currentView).toBe('home');
      expect(result.current.previousView).toBe('chat');
    });

    it('should track navigation history', () => {
      const { result } = renderHook(() => useViewNavigation());

      // Start at home, navigate to chat
      act(() => {
        result.current.navigateToChat();
      });
      expect(result.current.currentView).toBe('chat');
      expect(result.current.previousView).toBe('home');

      // Navigate back to home
      act(() => {
        result.current.navigateToHome();
      });
      expect(result.current.currentView).toBe('home');
      expect(result.current.previousView).toBe('chat');
    });
  });

  describe('canGoBack', () => {
    it('should be false when on home view', () => {
      const { result } = renderHook(() => useViewNavigation());

      expect(result.current.canGoBack).toBe(false);
    });

    it('should be true when on chat view', () => {
      const { result } = renderHook(() => useViewNavigation('chat'));

      expect(result.current.canGoBack).toBe(true);
    });

    it('should update when navigating', () => {
      const { result } = renderHook(() => useViewNavigation());

      expect(result.current.canGoBack).toBe(false);

      act(() => {
        result.current.navigateToChat();
      });

      expect(result.current.canGoBack).toBe(true);

      act(() => {
        result.current.navigateToHome();
      });

      expect(result.current.canGoBack).toBe(false);
    });
  });

  describe('goBack', () => {
    it('should navigate to home when on chat view', () => {
      const { result } = renderHook(() => useViewNavigation('chat'));

      act(() => {
        result.current.goBack();
      });

      expect(result.current.currentView).toBe('home');
    });

    it('should do nothing when on home view', () => {
      const { result } = renderHook(() => useViewNavigation());

      act(() => {
        result.current.goBack();
      });

      expect(result.current.currentView).toBe('home');
    });
  });
});
