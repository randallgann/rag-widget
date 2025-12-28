// Components
export { ChatWidget, default as default } from './components/ChatWidget';
export { ChatBubble } from './components/ChatBubble';
export { ChatWindow } from './components/ChatWindow';

// Hooks
export { useChatWidget } from './hooks/useChatWidget';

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
  ApiResponse
} from './types';

// Styles (for manual import if needed)
import './styles/widget.css';
