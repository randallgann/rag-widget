# RAG Widget Beta Testing Guide

Welcome to the RAG Widget beta testing program! This guide will help you integrate the chat widget into your React application.

## Prerequisites

- React 17.0.0 or higher
- Node.js 16 or higher
- Your Widget ID and API Key (provided by the RAG Widget team)

## Quick Start

### 1. Install the Package

```bash
npm install @rag-widget/chat-widget
```

### 2. Add the Widget to Your App

```tsx
import { ChatWidget } from '@rag-widget/chat-widget';
import '@rag-widget/chat-widget/dist/styles.css';

function App() {
  return (
    <div>
      {/* Your existing app content */}

      <ChatWidget
        widgetId="YOUR_WIDGET_ID"
        apiKey="YOUR_API_KEY"
        apiBaseUrl="https://llmexpert.io"
      />
    </div>
  );
}

export default App;
```

Replace `YOUR_WIDGET_ID` and `YOUR_API_KEY` with the credentials provided to you.

## Configuration Options

| Prop | Type | Required | Default | Description |
|------|------|----------|---------|-------------|
| `widgetId` | `string` | Yes | - | Your unique widget identifier |
| `apiKey` | `string` | Yes | - | Your API key (starts with `rw_live_`) |
| `apiBaseUrl` | `string` | Yes | - | API server URL: `https://llmexpert.io` |
| `position` | `string` | No | `'bottom-right'` | Widget position: `'bottom-right'`, `'bottom-left'`, `'top-right'`, `'top-left'` |
| `primaryColor` | `string` | No | From config | Primary theme color (hex) |
| `greeting` | `string` | No | From config | Initial greeting message |
| `placeholder` | `string` | No | From config | Input placeholder text |
| `showPoweredBy` | `boolean` | No | From config | Show "Powered by" footer |
| `onError` | `function` | No | - | Error callback: `(error: Error) => void` |
| `onMessageSent` | `function` | No | - | Message sent callback: `(message: string) => void` |
| `onMessageReceived` | `function` | No | - | Message received callback: `(message: Message) => void` |

## Example with All Options

```tsx
import { ChatWidget } from '@rag-widget/chat-widget';
import '@rag-widget/chat-widget/dist/styles.css';

function App() {
  return (
    <ChatWidget
      widgetId="YOUR_WIDGET_ID"
      apiKey="YOUR_API_KEY"
      apiBaseUrl="https://llmexpert.io"
      position="bottom-right"
      primaryColor="#3B82F6"
      greeting="Hello! How can I help you today?"
      placeholder="Type your question..."
      showPoweredBy={true}
      onError={(error) => console.error('Widget error:', error)}
      onMessageSent={(message) => console.log('Sent:', message)}
      onMessageReceived={(message) => console.log('Received:', message)}
    />
  );
}
```

## Advanced Usage

### Using the Hook for Custom UI

If you want to build a custom chat interface:

```tsx
import { useChatWidget } from '@rag-widget/chat-widget';

function CustomChat() {
  const {
    messages,
    isLoading,
    isConnected,
    config,
    error,
    sendMessage,
    clearMessages,
    retry
  } = useChatWidget({
    apiKey: 'YOUR_API_KEY',
    widgetId: 'YOUR_WIDGET_ID',
    apiBaseUrl: 'https://llmexpert.io'
  });

  const handleSend = (text: string) => {
    sendMessage(text);
  };

  return (
    <div>
      {messages.map(msg => (
        <div key={msg.id} className={msg.role}>
          {msg.content}
        </div>
      ))}
      {isLoading && <div>Thinking...</div>}
      <input
        onKeyDown={e => {
          if (e.key === 'Enter' && e.currentTarget.value) {
            handleSend(e.currentTarget.value);
            e.currentTarget.value = '';
          }
        }}
        placeholder="Type a message..."
      />
    </div>
  );
}
```

### Using the Provider for Shared State

For sharing chat state across multiple components:

```tsx
import { ChatWidgetProvider, useChatWidgetContext } from '@rag-widget/chat-widget';

function App() {
  return (
    <ChatWidgetProvider
      apiKey="YOUR_API_KEY"
      widgetId="YOUR_WIDGET_ID"
      apiBaseUrl="https://llmexpert.io"
    >
      <ChatMessages />
      <ChatInput />
    </ChatWidgetProvider>
  );
}

function ChatMessages() {
  const { messages, isLoading } = useChatWidgetContext();
  return (
    <div>
      {messages.map(msg => <div key={msg.id}>{msg.content}</div>)}
      {isLoading && <div>Loading...</div>}
    </div>
  );
}

function ChatInput() {
  const { sendMessage } = useChatWidgetContext();
  return (
    <input
      onKeyDown={e => {
        if (e.key === 'Enter' && e.currentTarget.value) {
          sendMessage(e.currentTarget.value);
          e.currentTarget.value = '';
        }
      }}
    />
  );
}
```

## Styling Customization

### CSS Variables

Override these CSS variables to customize the widget appearance:

```css
.rag-chat-widget {
  --rag-primary-color: #3B82F6;
  --rag-bg-color: #ffffff;
  --rag-text-color: #333333;
  --rag-border-color: #e0e0e0;
  --rag-shadow: 0 4px 12px rgba(0, 0, 0, 0.15);
  --rag-font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
}
```

### Custom Stylesheet

Import the styles and add your overrides:

```tsx
import '@rag-widget/chat-widget/dist/styles.css';
import './my-widget-overrides.css';
```

## Domain Whitelisting

Your domain must be whitelisted in your API key settings. If you see CORS errors, please contact us with your domain URL so we can add it to your allowed domains list.

**Required information:**
- Your full domain URL (e.g., `https://myapp.example.com`)
- Environment (development/staging/production)

## Troubleshooting

### Common Issues

**"Failed to fetch widget config"**
- Verify your `widgetId` is correct
- Verify your `apiKey` is correct and active
- Check that `apiBaseUrl` is set to `https://llmexpert.io`

**CORS errors**
- Your domain may not be whitelisted. Contact us to add your domain.

**Widget not appearing**
- Make sure you've imported the CSS: `import '@rag-widget/chat-widget/dist/styles.css'`
- Check browser console for errors

**Streaming not working**
- Ensure your browser supports Server-Sent Events (SSE)
- Check for ad blockers or security extensions that may block streaming

### Browser Support

- Chrome 60+
- Firefox 55+
- Safari 12+
- Edge 79+

## Feedback & Support

We'd love to hear your feedback during this beta period!

**Report issues or provide feedback:**
- Email: [your-support-email]
- GitHub Issues: [your-github-repo]/issues

**When reporting issues, please include:**
1. Browser and version
2. React version
3. Error messages from browser console
4. Steps to reproduce the issue

## Security Notes

- Never expose your API key in client-side code in public repositories
- Use environment variables for API keys in production
- The API key is sent via the `X-API-Key` header, not in the URL

```tsx
// Using environment variables (recommended)
<ChatWidget
  widgetId={process.env.REACT_APP_WIDGET_ID}
  apiKey={process.env.REACT_APP_API_KEY}
  apiBaseUrl="https://llmexpert.io"
/>
```

---

Thank you for participating in our beta program!
