import { Widget } from './widget';
import type { InitOptions } from './types';

export type { InitOptions, WidgetConfig, Message, Source, ChatSession, WidgetError } from './types';

let widgetInstance: Widget | null = null;

/**
 * Initialize the RAG Chat Widget
 * @param options Configuration options for the widget
 */
export function init(options: InitOptions): Widget {
  if (widgetInstance) {
    console.warn('RAGChatWidget: Widget already initialized. Call destroy() first to reinitialize.');
    return widgetInstance;
  }

  widgetInstance = new Widget(options);
  return widgetInstance;
}

/**
 * Destroy the current widget instance
 */
export function destroy(): void {
  if (widgetInstance) {
    widgetInstance.destroy();
    widgetInstance = null;
  }
}

/**
 * Get the current widget instance
 */
export function getInstance(): Widget | null {
  return widgetInstance;
}

// Default export for UMD
export default { init, destroy, getInstance };
