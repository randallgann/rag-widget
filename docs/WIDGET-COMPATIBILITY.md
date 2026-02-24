# RAG Widget - Website Framework Compatibility Overview

This document is the definitive reference for understanding how RAG Widget integrates with different website types and frameworks. It covers all three supported embedding methods, a decision matrix for choosing the right approach, technical details for each method, the shared API architecture, and a comprehensive platform compatibility summary.

---

## Table of Contents

1. [Overview](#overview)
2. [Quick Decision Matrix](#quick-decision-matrix)
3. [Method 1: React NPM Package](#method-1-react-npm-package)
4. [Method 2: Vanilla JavaScript Widget](#method-2-vanilla-javascript-widget)
5. [Method 3: Joomla Plugin](#method-3-joomla-plugin)
6. [Shared API Architecture](#shared-api-architecture)
7. [Platform Compatibility Summary](#platform-compatibility-summary)
8. [Browser Support](#browser-support)

---

## Overview

RAG Widget provides three distinct embedding methods so that virtually any website can add AI-powered chat capability backed by a custom knowledge base.

All three methods share the same foundation:

- **Single backend API**: All methods connect to the same public widget API at `/api/v1/widget/`
- **API key authentication**: Requests use the `X-API-Key` header; keys follow the `rw_live_*` prefix format and are bcrypt-hashed server-side
- **Domain whitelisting**: Each API key enforces an allowlist of permitted origin domains
- **Rate limiting**: All public endpoints are rate-limited per API key via `widgetRateLimiter`
- **SSE streaming**: Chat responses stream in real time using Server-Sent Events

The three methods differ in their installation mechanism, framework requirements, and the degree of customization they support.

---

## Quick Decision Matrix

Use this table to identify the recommended embedding method for your website type.

| Website Type / Framework | Recommended Method | Install Effort | Notes |
|---|---|---|---|
| React 17+ / Next.js / Gatsby / Remix | React NPM Package | Low — npm install | Native component integration, full TypeScript support |
| Vue.js / Angular / Svelte / Lit | Vanilla JS Widget | Low — script tag | Zero React dependency, shadow DOM isolation |
| WordPress | Vanilla JS Widget | Low — script tag | Paste embed code into theme or plugin |
| Drupal | Vanilla JS Widget | Low — script tag | Add via block or theme template |
| Static HTML / Jekyll / Hugo | Vanilla JS Widget | Low — script tag | Works anywhere HTML is editable |
| Squarespace / Wix | Vanilla JS Widget | Low — script tag | Paste into custom code/HTML widget |
| Shopify | Vanilla JS Widget | Low — script tag | Add to theme.liquid or via app embed |
| Joomla 4.x / 5.x | Joomla Plugin | None — admin panel | No-code setup via Extension Manager |
| PHP sites (Laravel, Symfony, CodeIgniter) | Vanilla JS Widget | Low — script tag | Add to base layout template |
| Ruby / Rails | Vanilla JS Widget | Low — script tag | Add to application.html.erb |
| Python / Django / Flask | Vanilla JS Widget | Low — script tag | Add to base.html template |
| .NET / ASP.NET | Vanilla JS Widget | Low — script tag | Add to _Layout.cshtml |
| Custom React-based platform | React NPM Package | Medium — npm + hooks/provider | Hook and provider APIs enable deep integration |

---

## Method 1: React NPM Package

**Package**: `@rag-widget/chat-widget` v0.1.3
**Best for**: React 17+ applications (Next.js, Gatsby, Remix, Vite-based apps)
**Demo app**: `widget-demo-app/` (Vite + React)

### Installation

```bash
npm install @rag-widget/chat-widget
# or
yarn add @rag-widget/chat-widget
```

**Peer dependencies**: React >= 17.0.0, ReactDOM >= 17.0.0

### Build Formats

| Format | File | Use Case |
|---|---|---|
| UMD (CommonJS) | `dist/index.js` | Node / bundlers (main entry) |
| ESM | `dist/index.esm.js` | Modern bundlers (tree-shaking) |
| TypeScript definitions | `dist/index.d.ts` | Type checking |
| Styles | `dist/styles.css` | Optional manual import |

### Integration Level A: Drop-in Component

The simplest integration — import and place `<ChatWidget>` anywhere in your component tree.

```tsx
import { ChatWidget } from '@rag-widget/chat-widget';
import '@rag-widget/chat-widget/dist/styles.css';

function App() {
  return (
    <div>
      <h1>My App</h1>
      <ChatWidget
        apiKey="rw_live_your_api_key"
        widgetId="your-widget-id"
        position="bottom-right"
        primaryColor="#007bff"
      />
    </div>
  );
}
```

**ChatWidgetProps reference:**

| Prop | Type | Required | Default | Description |
|---|---|---|---|---|
| `apiKey` | `string` | Yes | — | API key (`rw_live_*` format) |
| `widgetId` | `string` | Yes | — | Widget ID from the dashboard |
| `apiBaseUrl` | `string` | No | Current origin | API server URL |
| `position` | `'bottom-right' \| 'bottom-left' \| 'top-right' \| 'top-left'` | No | `'bottom-right'` | Widget position on the page |
| `primaryColor` | `string` | No | `'#007bff'` | Primary theme color (hex) |
| `greeting` | `string` | No | From widget config | Initial greeting message override |
| `placeholder` | `string` | No | From widget config | Input placeholder text override |
| `showPoweredBy` | `boolean` | No | From widget config | Show "Powered by" footer |
| `onError` | `(error: Error) => void` | No | — | Error event callback |
| `onMessageSent` | `(message: string) => void` | No | — | Called when user sends a message |
| `onMessageReceived` | `(message: Message) => void` | No | — | Called when assistant responds |

### Integration Level B: Hook-Based Custom UI

Use `useChatWidget` to build a completely custom chat interface while the hook handles all API communication.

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
    apiKey: 'rw_live_your_api_key',
    widgetId: 'your-widget-id',
    apiBaseUrl: 'https://your-api.com'
  });

  return (
    <div className="my-chat">
      <div className="messages">
        {messages.map(msg => (
          <div key={msg.id} className={`message message--${msg.role}`}>
            {msg.content}
          </div>
        ))}
        {isLoading && <div className="typing-indicator">Thinking...</div>}
      </div>
      {error && (
        <div className="error">
          Error: {error.message} <button onClick={retry}>Retry</button>
        </div>
      )}
      <input
        placeholder={config?.placeholder || 'Ask a question...'}
        onKeyDown={e => {
          if (e.key === 'Enter') {
            sendMessage(e.currentTarget.value);
            e.currentTarget.value = '';
          }
        }}
      />
    </div>
  );
}
```

**Hook return values:**

| Value | Type | Description |
|---|---|---|
| `messages` | `Message[]` | Conversation history |
| `isLoading` | `boolean` | True while awaiting a response |
| `isConnected` | `boolean` | API connection status |
| `config` | `WidgetConfig \| null` | Widget configuration from the server |
| `error` | `Error \| null` | Last error, if any |
| `sendMessage` | `(message: string) => void` | Send a user message |
| `clearMessages` | `() => void` | Clear conversation history |
| `retry` | `() => void` | Retry after an error |

### Integration Level C: Provider Pattern

Use `ChatWidgetProvider` and `useChatWidgetContext` to share widget state across multiple components in your tree.

```tsx
import { ChatWidgetProvider, useChatWidgetContext } from '@rag-widget/chat-widget';

function App() {
  return (
    <ChatWidgetProvider
      apiKey="rw_live_your_api_key"
      widgetId="your-widget-id"
    >
      <Header />
      <ChatMessages />
      <ChatInput />
    </ChatWidgetProvider>
  );
}

function ChatMessages() {
  const { messages, isLoading } = useChatWidgetContext();
  return (
    <div>
      {messages.map(msg => (
        <div key={msg.id} className={msg.role}>{msg.content}</div>
      ))}
      {isLoading && <p>Loading...</p>}
    </div>
  );
}

function ChatInput() {
  const { sendMessage } = useChatWidgetContext();
  return (
    <input
      placeholder="Ask something..."
      onKeyDown={e => {
        if (e.key === 'Enter') {
          sendMessage(e.currentTarget.value);
          e.currentTarget.value = '';
        }
      }}
    />
  );
}
```

### Exported Components

The package exports these components for use in custom integrations:

| Export | Type | Description |
|---|---|---|
| `ChatWidget` | Component | Full drop-in widget (bubble + window) |
| `ChatBubble` | Component | Just the floating button |
| `ChatWindow` | Component | Just the chat panel |
| `HomeView` | Component | Home/welcome view |
| `HeaderSection` | Component | Widget header bar |
| `StartChatCard` | Component | Prompt to begin a conversation |
| `TicketCategoryList` | Component | Categorized entry points |
| `BookmarksRow` | Component | Bookmark link row |
| `useChatWidget` | Hook | Core widget logic |
| `useViewNavigation` | Hook | Home/chat view navigation |
| `ChatWidgetProvider` | Provider | Shared state context |
| `useChatWidgetContext` | Hook | Consume shared state |

### Styling with CSS Variables

Override the widget appearance using CSS custom properties on the `.rag-chat-widget` class:

```css
.rag-chat-widget {
  --rag-primary-color: #007bff;
  --rag-bg-color: #ffffff;
  --rag-text-color: #333333;
  --rag-border-color: #e0e0e0;
  --rag-shadow: 0 4px 12px rgba(0, 0, 0, 0.15);
  --rag-font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
}
```

---

## Method 2: Vanilla JavaScript Widget

**Package**: `@rag-widget/chat-widget-vanilla` v1.0.0
**Best for**: Any website that can include a `<script>` tag — WordPress, Drupal, static HTML, Vue, Angular, Svelte, Squarespace, Wix, Shopify, PHP, Ruby, Python, .NET
**Zero external dependencies**

### Build Formats

| Format | File | Use Case |
|---|---|---|
| UMD | `dist/rag-widget.umd.js` | Browser `<script>` tag embed |
| ESM | `dist/index.esm.js` | ES module bundler import |
| TypeScript definitions | `dist/index.d.ts` | Type checking |

### Key Characteristics

- **Shadow DOM isolation**: The widget renders inside a shadow root, preventing CSS conflicts between the widget and the host site's stylesheet. No style leakage in either direction.
- **Cross-origin compatible**: Served from the `/widget-embed/` route with `Access-Control-Allow-Origin: *`, so it can be loaded from any domain.
- **Zero dependencies**: No React, no jQuery, no external libraries required.

### Script Tag Integration

This is the standard embed pattern. Add these lines before the closing `</body>` tag on any page where you want the widget to appear.

```html
<!-- Add before </body> -->
<script src="https://your-api-domain.com/widget-embed/rag-widget.umd.js"></script>
<script>
  RAGChatWidget.init({
    widgetId: 'your-widget-id',
    apiKey: 'rw_live_your_api_key',
    apiBaseUrl: 'https://your-api-domain.com',
    position: 'bottom-right',
    primaryColor: '#007bff'
  });
</script>
```

The dashboard generates this embed code automatically. Retrieve it via `GET /api/widgets/:id/embed-code` (authenticated) or copy it from the widget settings page.

### JavaScript API

The widget exposes three global functions under the `RAGChatWidget` namespace:

```javascript
// Initialize the widget (call once per page load)
RAGChatWidget.init(options);

// Programmatically remove the widget from the page
RAGChatWidget.destroy();

// Access the widget instance after initialization
const instance = RAGChatWidget.getInstance();
```

### InitOptions Reference

| Option | Type | Required | Default | Description |
|---|---|---|---|---|
| `widgetId` | `string` | Yes | — | Widget ID from the dashboard |
| `apiKey` | `string` | Yes | — | API key (`rw_live_*` format) |
| `apiBaseUrl` | `string` | No | Current origin | API server base URL |
| `position` | `'bottom-right' \| 'bottom-left' \| 'top-right' \| 'top-left'` | No | `'bottom-right'` | Widget position |
| `primaryColor` | `string` | No | From widget config | Primary theme color (hex) |
| `greeting` | `string` | No | From widget config | Initial greeting override |
| `placeholder` | `string` | No | From widget config | Input placeholder override |
| `showPoweredBy` | `boolean` | No | From widget config | Show "Powered by" footer |
| `onError` | `(error: WidgetError) => void` | No | — | Error event callback |
| `onReady` | `() => void` | No | — | Called when widget finishes initializing |
| `onOpen` | `() => void` | No | — | Called when chat window opens |
| `onClose` | `() => void` | No | — | Called when chat window closes |
| `onMessageSent` | `(message: string) => void` | No | — | Called when user sends a message |
| `onMessageReceived` | `(message: string) => void` | No | — | Called when assistant responds |

### WordPress Example

In a WordPress theme, add the embed block to `functions.php`:

```php
function add_ragwidget() {
    ?>
    <script src="https://your-api-domain.com/widget-embed/rag-widget.umd.js"></script>
    <script>
      RAGChatWidget.init({
        widgetId: 'your-widget-id',
        apiKey: 'rw_live_your_api_key',
        apiBaseUrl: 'https://your-api-domain.com'
      });
    </script>
    <?php
}
add_action('wp_footer', 'add_ragwidget');
```

### Vue / Angular / Svelte Example

In a non-React SPA, import and initialize in your app entry point:

```javascript
// In your main.js / main.ts
import RAGChatWidget from '@rag-widget/chat-widget-vanilla';

RAGChatWidget.init({
  widgetId: 'your-widget-id',
  apiKey: 'rw_live_your_api_key',
  apiBaseUrl: 'https://your-api-domain.com',
  position: 'bottom-right',
  onReady: () => console.log('Widget ready'),
  onError: (err) => console.error('Widget error:', err)
});
```

---

## Method 3: Joomla Plugin

**Plugin**: `plg_system_ragwidget` v1.0.0
**Best for**: Joomla 4.x and 5.x site owners who want zero-code integration
**Demo environment**: `joomla-demo-app/` (Joomla 5 + MariaDB via Docker Compose)

### Overview

The Joomla plugin is a system-level plugin that automatically injects the vanilla widget into all frontend pages of a Joomla site. Configuration happens entirely through the Joomla administrator panel — no coding required.

### How It Works

The plugin hooks into the `onBeforeCompileHead` Joomla event. When a frontend page is about to be rendered, the plugin:

1. Checks that it is running on the frontend site (not the admin panel)
2. Reads the Widget ID and API key from the plugin parameters
3. Skips injection if either is empty
4. Uses the Joomla Web Asset Manager to load two scripts:
   - `plg_system_ragwidget.widget` — the vanilla widget core (`rag-widget-loader.js`)
   - `plg_system_ragwidget.init` — the initialization script (`ragwidget-init.js`)
5. Passes configuration to JavaScript using `$document->addScriptOptions('ragwidget', $config)`
6. All user-supplied strings are sanitized with `htmlspecialchars` before passing to JavaScript (XSS protection)

### Installation

1. Download or build the plugin ZIP file
2. Log in to the Joomla administrator panel
3. Navigate to **Extensions > Manage > Install**
4. Upload the ZIP file
5. After installation, navigate to **Extensions > Plugins**
6. Search for "RAG Widget" and click to open
7. Set **Status** to **Enabled**
8. Configure the required parameters (see below)
9. Save

### Admin Panel Configuration

**Basic Settings:**

| Parameter | Description | Required |
|---|---|---|
| Widget ID | The UUID of your widget from the RAG Widget dashboard | Yes |
| API Key | Your API key (`rw_live_*` format) | Yes |
| API URL | Base URL of your RAG Widget API server | Yes (defaults to `https://api.ragwidget.com`) |

**Appearance Settings:**

| Parameter | Description | Default |
|---|---|---|
| Position | Widget corner placement | `bottom-right` |
| Primary Color | Theme color (hex) | `#3B82F6` |
| Show Powered By | Display "Powered by" branding | Yes |

**Advanced Settings:**

| Parameter | Description |
|---|---|
| Custom Greeting | Override the greeting message from the widget config |
| Custom Placeholder | Override the input placeholder text |

### Demo Environment

To test the plugin locally with a full Joomla environment:

```bash
cd joomla-demo-app
docker-compose up -d
```

This starts:
- Joomla 5 at `http://localhost:8080`
- MariaDB 10.11 database backend
- phpMyAdmin at `http://localhost:8081` (start with `--profile tools`)

The plugin dist files are mounted from `../joomla-plugin/dist` into the Joomla container at `/var/www/html/tmp/ragwidget-plugin`.

---

## Shared API Architecture

All three embedding methods communicate with the same set of public API endpoints. This section documents the full API surface that the widgets depend on.

### Public Widget Endpoints

These endpoints are accessible to any client with a valid API key. They do not require Auth0 authentication.

| Method | Endpoint | Description |
|---|---|---|
| `GET` | `/api/v1/widget/:widgetId/config` | Retrieve widget configuration (branding, greeting, position, feature flags) |
| `POST` | `/api/v1/widget/:widgetId/query` | One-shot query against the widget's knowledge base (no persistent session) |
| `POST` | `/api/v1/widget/:widgetId/sessions` | Create a new chat session (returns `sessionId` and `expiresAt`) |
| `POST` | `/api/v1/widget/:widgetId/sessions/:sessionId/messages` | Send a message in an existing session; response streams via SSE |

### Security Middleware Stack

Every request to `/api/v1/widget/*` passes through three middleware layers in order:

```
Request
  → apiKeyAuth        (validates X-API-Key header, loads widget + channel context)
  → validateOrigin    (checks Origin/Referer against API key's allowed domains)
  → widgetRateLimiter (enforces per-key rate limits)
  → controller
```

**API key authentication (`apiKeyAuth`):**
- Requires `X-API-Key` header
- Key must begin with `rw_live_`
- Keys are bcrypt-hashed server-side; the middleware verifies against all active keys
- On success, attaches `req.apiKey`, `req.widget`, `req.channel`, and `req.widgetUserId` to the request

**Origin validation (`validateOrigin`):**
- Extracts the domain from the `Origin` or `Referer` header
- Checks the domain against `req.apiKey.allowedDomains`
- In production, requests without an origin header are rejected if the key has domain restrictions
- Use the dashboard to configure allowed domains per API key

**Rate limiting (`widgetRateLimiter`):**
- Applied per API key
- Prevents abuse and protects backend resources

### Session Lifecycle

```
Widget loads → GET /config           (fetch branding and settings)
User starts chat → POST /sessions    (returns sessionId, expiresAt)
User sends message → POST /sessions/:id/messages  (streams SSE response)
Session expires after 1 hour of inactivity
```

### Widget Management Endpoints (Dashboard)

Widget creation, configuration, and embed code generation are handled by a separate set of authenticated endpoints (Auth0 required). These are used by the dashboard, not by the embedded widgets.

| Method | Endpoint | Description |
|---|---|---|
| `GET` | `/api/widgets` | List all widgets for the authenticated user |
| `POST` | `/api/widgets` | Create a new widget |
| `GET` | `/api/widgets/:id` | Get a single widget |
| `PUT` | `/api/widgets/:id` | Update widget settings |
| `DELETE` | `/api/widgets/:id` | Delete a widget |
| `GET` | `/api/widgets/:id/embed-code` | Get the auto-generated script tag embed code |
| `POST` | `/api/widgets/centric` | Create a widget (widget-centric mode, no channel dependency) |

---

## Platform Compatibility Summary

The following table provides a comprehensive view of all supported platforms and which method to use for each.

| Platform / Framework | Recommended Method | Install Effort | Custom UI | Shadow DOM Isolation | TypeScript | Admin Panel |
|---|---|---|---|---|---|---|
| React 17+ | React NPM Package | npm install | Yes (hook/provider) | No | Yes | No |
| Next.js | React NPM Package | npm install | Yes (hook/provider) | No | Yes | No |
| Gatsby | React NPM Package | npm install | Yes (hook/provider) | No | Yes | No |
| Remix | React NPM Package | npm install | Yes (hook/provider) | No | Yes | No |
| Vue.js | Vanilla JS Widget | script tag / npm | No | Yes | Yes (types exported) | No |
| Angular | Vanilla JS Widget | script tag / npm | No | Yes | Yes (types exported) | No |
| Svelte | Vanilla JS Widget | script tag / npm | No | Yes | Yes (types exported) | No |
| WordPress | Vanilla JS Widget | script tag | No | Yes | No | No |
| Drupal | Vanilla JS Widget | script tag | No | Yes | No | No |
| Joomla 4.x | Joomla Plugin | Extension Manager | No | Yes (via plugin) | No | Yes |
| Joomla 5.x | Joomla Plugin | Extension Manager | No | Yes (via plugin) | No | Yes |
| Static HTML | Vanilla JS Widget | script tag | No | Yes | No | No |
| Squarespace | Vanilla JS Widget | code injection | No | Yes | No | No |
| Wix | Vanilla JS Widget | HTML widget | No | Yes | No | No |
| Shopify | Vanilla JS Widget | theme liquid | No | Yes | No | No |
| Custom CMS | Vanilla JS Widget | script tag | No | Yes | No | No |
| PHP (Laravel / Symfony) | Vanilla JS Widget | script tag | No | Yes | No | No |
| Ruby / Rails | Vanilla JS Widget | script tag | No | Yes | No | No |
| Python / Django / Flask | Vanilla JS Widget | script tag | No | Yes | No | No |
| .NET / ASP.NET | Vanilla JS Widget | script tag | No | Yes | No | No |

**Column definitions:**

- **Custom UI**: Whether the method supports building a fully custom chat interface (beyond CSS overrides)
- **Shadow DOM Isolation**: Whether the widget's styles are encapsulated from the host page's CSS
- **TypeScript**: Whether TypeScript types are available for the integration
- **Admin Panel**: Whether configuration can be managed through a web admin UI without writing code

---

## Browser Support

All three embedding methods support the following browsers:

| Browser | Minimum Version |
|---|---|
| Chrome | 60+ |
| Firefox | 55+ |
| Safari | 12+ |
| Edge | 79+ |

Shadow DOM (used by the Vanilla JS widget) is supported in all of the above versions. Server-Sent Events (SSE), used for streaming responses, is also supported across all listed browsers.

---

## Summary

| | React NPM Package | Vanilla JS Widget | Joomla Plugin |
|---|---|---|---|
| **Package** | `@rag-widget/chat-widget` v0.1.3 | `@rag-widget/chat-widget-vanilla` v1.0.0 | `plg_system_ragwidget` v1.0.0 |
| **Requires** | React 17+ | Nothing | Joomla 4.x or 5.x |
| **Install** | `npm install` | `<script>` tag | Extension Manager ZIP |
| **Customization** | Deep (hook, provider, CSS vars) | Event callbacks, CSS vars | Admin panel only |
| **Style Isolation** | No (global CSS) | Yes (Shadow DOM) | Yes (Shadow DOM via vanilla) |
| **Dashboard Embed Code** | No | Yes (`GET /api/widgets/:id/embed-code`) | No (admin panel) |
| **Best for** | React/Next.js/Gatsby/Remix | Any other website | Joomla site owners |
