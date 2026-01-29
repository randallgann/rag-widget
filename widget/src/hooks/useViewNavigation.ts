import { useState, useCallback } from 'react';
import type { WidgetView } from '../types';

interface ViewNavigationState {
  currentView: WidgetView;
  previousView: WidgetView | null;
}

export interface UseViewNavigationReturn {
  currentView: WidgetView;
  previousView: WidgetView | null;
  canGoBack: boolean;
  navigateToChat: () => void;
  navigateToHome: () => void;
  goBack: () => void;
}

export const useViewNavigation = (
  initialView: WidgetView = 'home'
): UseViewNavigationReturn => {
  const [state, setState] = useState<ViewNavigationState>({
    currentView: initialView,
    previousView: null,
  });

  const navigateToChat = useCallback(() => {
    setState((prev) => ({
      currentView: 'chat',
      previousView: prev.currentView,
    }));
  }, []);

  const navigateToHome = useCallback(() => {
    setState((prev) => ({
      currentView: 'home',
      previousView: prev.currentView,
    }));
  }, []);

  const goBack = useCallback(() => {
    if (state.currentView !== 'home') {
      setState((prev) => ({
        currentView: 'home',
        previousView: prev.currentView,
      }));
    }
  }, [state.currentView]);

  const canGoBack = state.currentView !== 'home';

  return {
    currentView: state.currentView,
    previousView: state.previousView,
    canGoBack,
    navigateToChat,
    navigateToHome,
    goBack,
  };
};
