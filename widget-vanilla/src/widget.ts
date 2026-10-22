import type { InitOptions, WidgetConfig, Message, WidgetError } from './types';
import { ApiClient } from './api-client';
import { ChatBubble } from './ui/chat-bubble';
import { ChatWindow } from './ui/chat-window';
import { HomeView } from './ui/home-view';
import styles from './styles/widget.css';
import { visitorErrorMessage } from './errors';

type WidgetView = 'home' | 'chat';

export class Widget {
  private options: InitOptions;
  private apiClient: ApiClient;
  private config: WidgetConfig | null = null;
  private sessionId: string | null = null;
  private messages: Message[] = [];
  private isOpen: boolean = false;
  private isLoading: boolean = false;
  private streamingContent: string = '';
  private currentView: WidgetView = 'chat';

  private container: HTMLElement;
  private shadowRoot: ShadowRoot;
  private bubble: ChatBubble | null = null;
  private window: ChatWindow | null = null;
  private homeView: HomeView | null = null;

  constructor(options: InitOptions) {
    this.options = options;
    this.apiClient = new ApiClient(
      options.widgetId,
      options.apiKey,
      options.apiBaseUrl || window.location.origin
    );

    // Create container and shadow DOM
    this.container = document.createElement('div');
    this.container.id = 'rag-chat-widget-container';
    document.body.appendChild(this.container);
    this.shadowRoot = this.container.attachShadow({ mode: 'closed' });

    // Inject styles
    const styleEl = document.createElement('style');
    styleEl.textContent = styles;
    this.shadowRoot.appendChild(styleEl);

    // Initialize
    this.init();
  }

  private async init(): Promise<void> {
    try {
      // Fetch config from API
      const configResult = await this.apiClient.getConfig();

      if (configResult.status !== 'success' || !configResult.data) {
        throw new Error(configResult.message || 'Failed to load widget configuration');
      }

      this.config = {
        ...configResult.data,
        position: this.options.position || configResult.data.position,
        primaryColor: this.options.primaryColor || configResult.data.primaryColor,
        greeting: this.options.greeting !== undefined ? this.options.greeting : configResult.data.greeting,
        placeholder: this.options.placeholder || configResult.data.placeholder,
        showPoweredBy: this.options.showPoweredBy !== undefined
          ? this.options.showPoweredBy
          : configResult.data.showPoweredBy,
      };

      // Create UI components
      this.bubble = new ChatBubble(
        this.shadowRoot,
        this.config.position,
        this.config.primaryColor,
        () => this.toggle()
      );

      // Check if home view is enabled
      const homeViewEnabled = this.config.homeView?.enabled ?? false;

      if (homeViewEnabled && this.config.homeView) {
        // Create home view as initial view
        this.currentView = 'home';
        this.homeView = new HomeView(
          this.shadowRoot,
          this.config,
          this.config.homeView,
          () => this.navigateToChat(),
          () => this.close()
        );
      }

      // Always create chat window (may be hidden initially if home view is enabled)
      this.window = new ChatWindow(
        this.shadowRoot,
        this.config,
        () => this.close(),
        (message) => this.sendMessage(message)
      );

      // Add USP message if present, then greeting
      if (this.config.uspText) {
        this.addMessage({
          id: 'usp',
          role: 'assistant',
          content: `**${this.config.uspText}**`,
          timestamp: new Date(),
        });
      }
      if (this.config.greeting) {
        this.addMessage({
          id: 'greeting',
          role: 'assistant',
          content: this.config.greeting,
          timestamp: new Date(),
        });
      }

      // Notify ready
      this.options.onReady?.();
    } catch (error) {
      const widgetError: WidgetError = {
        code: 'INIT_ERROR',
        message: error instanceof Error ? error.message : 'Failed to initialize widget',
      };
      this.options.onError?.(widgetError);
      console.error('RAG Widget initialization error:', widgetError);
    }
  }

  private async ensureSession(): Promise<string> {
    if (this.sessionId) {
      return this.sessionId;
    }

    const result = await this.apiClient.createSession();
    if (result.status !== 'success' || !result.data) {
      throw new Error(result.message || 'Failed to create session');
    }

    this.sessionId = result.data.sessionId;
    return this.sessionId;
  }

  private addMessage(message: Message): void {
    this.messages.push(message);
    this.window?.addMessage(message);
  }

  async sendMessage(content: string): Promise<void> {
    if (this.isLoading || !content.trim()) return;

    this.isLoading = true;
    this.window?.setLoading(true);

    // Add user message
    const userMessage: Message = {
      id: `user-${Date.now()}`,
      role: 'user',
      content,
      timestamp: new Date(),
    };
    this.addMessage(userMessage);
    this.options.onMessageSent?.(content);

    try {
      const sessionId = await this.ensureSession();

      // Show typing indicator
      this.window?.showTyping();

      // Create streaming assistant message
      this.streamingContent = '';
      const assistantMessage: Message = {
        id: `assistant-${Date.now()}`,
        role: 'assistant',
        content: '',
        timestamp: new Date(),
        isStreaming: true,
      };
      this.addMessage(assistantMessage);
      this.window?.hideTyping();

      // Send message and handle streaming response
      await this.apiClient.sendMessage(
        sessionId,
        content,
        // onChunk
        (chunk) => {
          this.streamingContent += chunk;
          this.window?.updateStreamingMessage(this.streamingContent);
        },
        // onComplete
        (sources) => {
          assistantMessage.content = this.streamingContent;
          assistantMessage.isStreaming = false;
          assistantMessage.sources = sources;
          this.window?.finalizeStreamingMessage(sources);
          this.options.onMessageReceived?.(this.streamingContent);
          this.isLoading = false;
          this.window?.setLoading(false);
        },
        // onError
        (error) => {
          this.handleError(error);
          this.isLoading = false;
          this.window?.setLoading(false);
        }
      );
    } catch (error) {
      this.handleError({
        code: 'SEND_ERROR',
        message: error instanceof Error ? error.message : 'Failed to send message',
      });
      this.isLoading = false;
      this.window?.setLoading(false);
    }
  }

  private handleError(error: WidgetError): void {
    this.window?.hideTyping();
    // Drop the empty answer bubble of the message that failed, then show the visitor one line
    // (Issue #34: never a billing error); Retry puts the conversation back.
    const last = this.messages[this.messages.length - 1];
    if (last && last.role === 'assistant' && last.isStreaming && !last.content) {
      this.messages.pop();
    }
    this.window?.showError(visitorErrorMessage(error), () => this.window?.restoreMessages(this.messages));
    this.options.onError?.(error);
    console.error('RAG Widget error:', error);
  }

  toggle(): void {
    if (this.isOpen) {
      this.close();
    } else {
      this.open();
    }
  }

  open(): void {
    this.isOpen = true;
    this.bubble?.setOpen(true);
    // Show the appropriate view based on current state
    if (this.currentView === 'home' && this.homeView) {
      this.homeView.setOpen(true);
      this.window?.setOpen(false);
    } else {
      this.homeView?.setOpen(false);
      this.window?.setOpen(true);
    }
    this.options.onOpen?.();
  }

  close(): void {
    this.isOpen = false;
    this.bubble?.setOpen(false);
    this.homeView?.setOpen(false);
    this.window?.setOpen(false);
    this.options.onClose?.();
  }

  private navigateToChat(): void {
    this.currentView = 'chat';
    this.homeView?.setOpen(false);
    this.window?.setOpen(true);
  }

  private navigateToHome(): void {
    this.currentView = 'home';
    this.window?.setOpen(false);
    this.homeView?.setOpen(true);
  }

  destroy(): void {
    this.bubble?.destroy();
    this.homeView?.destroy();
    this.window?.destroy();
    this.container.remove();
  }

  // Public methods for external control
  isWidgetOpen(): boolean {
    return this.isOpen;
  }

  getMessages(): Message[] {
    return [...this.messages];
  }

  clearMessages(): void {
    this.messages = [];
    this.sessionId = null;
    // Re-add USP and greeting if configured
    if (this.config?.uspText) {
      this.addMessage({
        id: 'usp',
        role: 'assistant',
        content: `**${this.config.uspText}**`,
        timestamp: new Date(),
      });
    }
    if (this.config?.greeting) {
      this.addMessage({
        id: 'greeting',
        role: 'assistant',
        content: this.config.greeting,
        timestamp: new Date(),
      });
    }
  }
}
