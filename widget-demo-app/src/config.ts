/**
 * Runtime configuration for the Widget Demo App.
 *
 * Configuration priority:
 * 1. Runtime config from window.RUNTIME_ENV (injected by docker-entrypoint.sh)
 * 2. Vite environment variables (from .env files or build-time)
 * 3. Default values
 */

export interface RuntimeConfig {
  apiUrl: string;
  widgetId: string;
  apiKey: string;
  environment: 'development' | 'staging' | 'production';
}

declare global {
  interface Window {
    RUNTIME_ENV?: Partial<RuntimeConfig>;
  }
}

// Get configuration value with fallback chain
function getConfigValue<K extends keyof RuntimeConfig>(
  key: K,
  envKey: string,
  defaultValue: RuntimeConfig[K]
): RuntimeConfig[K] {
  // Check runtime config first (set by docker-entrypoint.sh)
  if (window.RUNTIME_ENV?.[key]) {
    return window.RUNTIME_ENV[key] as RuntimeConfig[K];
  }

  // Check Vite environment variables
  const envValue = import.meta.env[envKey];
  if (envValue) {
    return envValue as RuntimeConfig[K];
  }

  // Fall back to default
  return defaultValue;
}

export const config: RuntimeConfig = {
  apiUrl: getConfigValue('apiUrl', 'VITE_API_URL', 'http://localhost:3001'),
  widgetId: getConfigValue('widgetId', 'VITE_WIDGET_ID', 'demo-widget'),
  apiKey: getConfigValue('apiKey', 'VITE_API_KEY', ''),
  environment: getConfigValue('environment', 'VITE_ENVIRONMENT', 'development') as RuntimeConfig['environment']
};

// Log configuration in development (without exposing API key)
if (config.environment === 'development') {
  console.log('Widget Demo App Configuration:', {
    apiUrl: config.apiUrl,
    widgetId: config.widgetId,
    apiKey: config.apiKey ? '***configured***' : '***not configured***',
    environment: config.environment
  });
}
