import type { Message } from '../types';

export class MessageList {
  private container: HTMLElement;
  private streamingMessageElement: HTMLElement | null = null;
  private typingElement: HTMLElement | null = null;

  constructor(container: HTMLElement) {
    this.container = container;
  }

  addMessage(message: Message): void {
    this.hideTyping();

    const messageEl = document.createElement('div');
    messageEl.className = `rag-message ${message.role}`;
    messageEl.dataset.messageId = message.id;
    messageEl.innerHTML = `
      <div class="rag-message-content">${this.formatContent(message.content)}</div>
    `;

    if (message.isStreaming) {
      this.streamingMessageElement = messageEl;
    }

    this.container.appendChild(messageEl);
    this.scrollToBottom();
  }

  updateStreamingMessage(content: string): void {
    if (this.streamingMessageElement) {
      const contentEl = this.streamingMessageElement.querySelector('.rag-message-content')!;
      contentEl.innerHTML = this.formatContent(content);
      this.scrollToBottom();
    }
  }

  finalizeStreamingMessage(sources?: Array<{ title: string; url?: string }>): void {
    if (this.streamingMessageElement && sources && sources.length > 0) {
      const sourcesHtml = `
        <div class="rag-sources">
          <div class="rag-sources-title">Sources:</div>
          ${sources.map(s => s.url
            ? `<a href="${this.escapeAttr(s.url)}" class="rag-source-link" target="_blank" rel="noopener">${this.escapeHtml(s.title)}</a>`
            : `<span class="rag-source-link">${this.escapeHtml(s.title)}</span>`
          ).join('')}
        </div>
      `;
      this.streamingMessageElement.innerHTML += sourcesHtml;
    }
    this.streamingMessageElement = null;
  }

  showTyping(): void {
    if (this.typingElement) return;

    this.typingElement = document.createElement('div');
    this.typingElement.className = 'rag-typing';
    this.typingElement.innerHTML = `
      <div class="rag-typing-dot"></div>
      <div class="rag-typing-dot"></div>
      <div class="rag-typing-dot"></div>
    `;
    this.container.appendChild(this.typingElement);
    this.scrollToBottom();
  }

  hideTyping(): void {
    if (this.typingElement) {
      this.typingElement.remove();
      this.typingElement = null;
    }
  }

  private formatContent(content: string): string {
    // Basic markdown-like formatting
    let formatted = this.escapeHtml(content);

    // Code blocks
    formatted = formatted.replace(/```(\w*)\n([\s\S]*?)```/g, '<pre><code>$2</code></pre>');

    // Inline code
    formatted = formatted.replace(/`([^`]+)`/g, '<code>$1</code>');

    // Bold
    formatted = formatted.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');

    // Italic
    formatted = formatted.replace(/\*([^*]+)\*/g, '<em>$1</em>');

    // Line breaks
    formatted = formatted.replace(/\n/g, '<br>');

    return formatted;
  }

  private escapeHtml(text: string): string {
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
  }

  private escapeAttr(text: string): string {
    return text.replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  private scrollToBottom(): void {
    this.container.scrollTop = this.container.scrollHeight;
  }
}
