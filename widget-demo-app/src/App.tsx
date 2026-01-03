import { ChatWidget } from '@rag-widget/chat-widget';
import '@rag-widget/chat-widget/dist/styles.css';
import { config } from './config';

function App() {
  const isConfigured = config.apiKey && config.widgetId;

  return (
    <div className="demo-app">
      <header className="demo-header">
        <h1>RAG Widget Demo</h1>
        <span className={`env-badge env-${config.environment}`}>
          {config.environment}
        </span>
      </header>

      <main className="demo-main">
        <section className="demo-section">
          <h2>Widget Preview</h2>
          {isConfigured ? (
            <p>The widget appears in the bottom-right corner of this page.</p>
          ) : (
            <div className="config-warning">
              <h3>Configuration Required</h3>
              <p>Please set the following environment variables:</p>
              <ul>
                <li><code>VITE_API_URL</code> - API server URL (default: http://localhost:3001)</li>
                <li><code>VITE_WIDGET_ID</code> - Your widget ID</li>
                <li><code>VITE_API_KEY</code> - Your API key</li>
              </ul>
              <p>Create a <code>.env.local</code> file or pass them via Docker environment variables.</p>
            </div>
          )}
        </section>

        <section className="demo-section">
          <h2>Current Configuration</h2>
          <dl className="config-list">
            <div className="config-item">
              <dt>API URL:</dt>
              <dd><code>{config.apiUrl}</code></dd>
            </div>
            <div className="config-item">
              <dt>Widget ID:</dt>
              <dd><code>{config.widgetId || '(not set)'}</code></dd>
            </div>
            <div className="config-item">
              <dt>API Key:</dt>
              <dd><code>{config.apiKey ? '***configured***' : '(not set)'}</code></dd>
            </div>
            <div className="config-item">
              <dt>Environment:</dt>
              <dd><code>{config.environment}</code></dd>
            </div>
          </dl>
        </section>

        <section className="demo-section">
          <h2>Integration Code</h2>
          <pre className="code-block">
            <code>{`import { ChatWidget } from '@rag-widget/chat-widget';
import '@rag-widget/chat-widget/dist/styles.css';

function App() {
  return (
    <ChatWidget
      apiKey="${config.apiKey || 'your-api-key'}"
      widgetId="${config.widgetId || 'your-widget-id'}"
      apiBaseUrl="${config.apiUrl}"
      position="bottom-right"
      primaryColor="#007bff"
    />
  );
}`}</code>
          </pre>
        </section>
      </main>

      <footer className="demo-footer">
        <p>
          RAG Widget Demo App &middot;{' '}
          <a href="https://github.com/randallgann/rag-widget" target="_blank" rel="noopener noreferrer">
            GitHub
          </a>
        </p>
      </footer>

      {isConfigured && (
        <ChatWidget
          apiKey={config.apiKey}
          widgetId={config.widgetId}
          apiBaseUrl={config.apiUrl}
          position="bottom-right"
          primaryColor="#007bff"
          onError={(error) => console.error('Widget error:', error)}
        />
      )}
    </div>
  );
}

export default App;
