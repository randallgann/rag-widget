// Components
export { ChatWidget, default as default } from './components/ChatWidget';
export { ChatBubble } from './components/ChatBubble';
export { ChatWindow } from './components/ChatWindow';

// Home View Components
export { HomeView } from './components/views/HomeView';
export { HeaderSection } from './components/home/HeaderSection';
export { StartChatCard } from './components/home/StartChatCard';
export { TicketCategoryList } from './components/home/TicketCategoryList';
export { BookmarksRow } from './components/home/BookmarksRow';

// Hooks
export { useChatWidget } from './hooks/useChatWidget';
export { useViewNavigation } from './hooks/useViewNavigation';

// Providers
export { ChatWidgetProvider, useChatWidgetContext } from './providers/ChatWidgetProvider';

// Types
export type {
  ChatWidgetProps,
  ChatBubbleProps,
  ChatWindowProps,
  WidgetConfig,
  Message,
  Source,
  ChatSession,
  UsageInfo,
  ApiResponse,
  // Home View Types
  WidgetView,
  HomeViewConfig,
  TicketCategory,
  Bookmark,
} from './types';

// Styles (for manual import if needed)
import './styles/widget.css';
