import type { Message, WidgetConfig } from '../types';
import { MessageList } from './message-list';
import { InputForm } from './input-form';

export class ChatWindow {
  private element: HTMLDivElement;
  private messageList: MessageList;
  private inputForm: InputForm;
  private config: WidgetConfig;
  private onClose: () => void;

  constructor(
    container: ShadowRoot,
    config: WidgetConfig,
    onClose: () => void,
    onSendMessage: (message: string) => void
  ) {
    this.config = config;
    this.onClose = onClose;
    this.element = this.createElement();
    this.messageList = new MessageList(
      this.element.querySelector('.rag-messages')!
    );
    this.inputForm = new InputForm(
      this.element.querySelector('.rag-input-container')!,
      config.placeholder,
      onSendMessage
    );
    container.appendChild(this.element);
  }

  private createElement(): HTMLDivElement {
    const div = document.createElement('div');
    div.className = `rag-window ${this.config.position}`;
    div.style.setProperty('--rag-primary-color', this.config.primaryColor);
    div.innerHTML = `
      <div class="rag-header">
        <h3 class="rag-header-title">${this.escapeHtml(this.config.name || 'Chat')}</h3>
        <button class="rag-header-close" aria-label="Close chat">
          <svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">
            <path fill="currentColor" d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/>
          </svg>
        </button>
      </div>
      <div class="rag-messages"></div>
      <div class="rag-input-container"></div>
      ${this.config.showPoweredBy ? `
        <div class="rag-powered-by">
          Powered by <a href="https://ragwidget.com" target="_blank" rel="noopener">RAG Widget</a>
        </div>
      ` : ''}
    `;

    const closeBtn = div.querySelector('.rag-header-close')!;
    closeBtn.addEventListener('click', () => this.onClose());

    return div;
  }

  private escapeHtml(text: string): string {
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
  }

  setOpen(open: boolean): void {
    this.element.classList.toggle('open', open);
    if (open) {
      this.inputForm.focus();
    }
  }

  addMessage(message: Message): void {
    this.messageList.addMessage(message);
  }

  updateStreamingMessage(content: string): void {
    this.messageList.updateStreamingMessage(content);
  }

  finalizeStreamingMessage(sources?: Array<{ title: string; url?: string }>): void {
    this.messageList.finalizeStreamingMessage(sources);
  }

  showTyping(): void {
    this.messageList.showTyping();
  }

  hideTyping(): void {
    this.messageList.hideTyping();
  }

  setLoading(loading: boolean): void {
    this.inputForm.setDisabled(loading);
  }

  /** Re-render the conversation (after showError replaced it). */
  restoreMessages(messages: Message[]): void {
    const messagesContainer = this.element.querySelector('.rag-messages')!;
    messagesContainer.innerHTML = '';
    for (const message of messages) {
      this.messageList.addMessage({ ...message, isStreaming: false });
    }
  }

  showError(message: string, onRetry: () => void): void {
    const messagesContainer = this.element.querySelector('.rag-messages')!;
    messagesContainer.innerHTML = `
      <div class="rag-error">
        <p class="rag-error-message">${this.escapeHtml(message)}</p>
        <button class="rag-error-retry">Retry</button>
      </div>
    `;
    const retryBtn = messagesContainer.querySelector('.rag-error-retry')!;
    retryBtn.addEventListener('click', onRetry);
  }

  destroy(): void {
    this.element.remove();
  }
}
