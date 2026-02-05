import type { HomeViewConfig, WidgetConfig } from '../types';

export class HomeView {
  private element: HTMLDivElement;
  private config: WidgetConfig;
  private homeViewConfig: HomeViewConfig;
  private onStartChat: () => void;
  private onClose: () => void;

  constructor(
    container: ShadowRoot,
    config: WidgetConfig,
    homeViewConfig: HomeViewConfig,
    onStartChat: () => void,
    onClose: () => void
  ) {
    this.config = config;
    this.homeViewConfig = homeViewConfig;
    this.onStartChat = onStartChat;
    this.onClose = onClose;
    this.element = this.createElement();
    container.appendChild(this.element);
  }

  private createElement(): HTMLDivElement {
    const div = document.createElement('div');
    div.className = `rag-window rag-home-view ${this.config.position}`;
    div.style.setProperty('--rag-primary-color', this.config.primaryColor);

    const bookmarksHtml = this.homeViewConfig.bookmarks.length > 0
      ? `
        <div class="rag-home-bookmarks">
          ${this.homeViewConfig.bookmarks.map(bookmark => `
            <a href="${this.escapeHtml(bookmark.url)}" target="_blank" rel="noopener noreferrer" class="rag-home-bookmark">
              <svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg" class="rag-home-bookmark-icon">
                <path fill="currentColor" d="M19 19H5V5h7V3H5c-1.11 0-2 .9-2 2v14c0 1.1.89 2 2 2h14c1.1 0 2-.9 2-2v-7h-2v7zM14 3v2h3.59l-9.83 9.83 1.41 1.41L19 6.41V10h2V3h-7z"/>
              </svg>
              ${this.escapeHtml(bookmark.label)}
            </a>
          `).join('')}
        </div>
      `
      : '';

    const categoriesHtml = this.homeViewConfig.ticketCategories.length > 0
      ? `
        <div class="rag-home-categories">
          <div class="rag-home-categories-title">Quick links</div>
          ${this.homeViewConfig.ticketCategories.map(category => `
            <button class="rag-home-category" data-category-id="${this.escapeHtml(category.id)}">
              ${this.escapeHtml(category.label)}
            </button>
          `).join('')}
        </div>
      `
      : '';

    const startChatHtml = this.homeViewConfig.showStartChat
      ? `
        <button class="rag-home-start-chat">
          <svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg" class="rag-home-chat-icon">
            <path fill="currentColor" d="M20 2H4c-1.1 0-2 .9-2 2v18l4-4h14c1.1 0 2-.9 2-2V4c0-1.1-.9-2-2-2zm0 14H6l-2 2V4h16v12z"/>
          </svg>
          Start a conversation
        </button>
      `
      : '';

    div.innerHTML = `
      <div class="rag-header">
        <h3 class="rag-header-title">${this.escapeHtml(this.config.name || 'Help Center')}</h3>
        <button class="rag-header-close" aria-label="Close">
          <svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">
            <path fill="currentColor" d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/>
          </svg>
        </button>
      </div>
      <div class="rag-home-content">
        ${this.homeViewConfig.logoUrl ? `
          <img src="${this.escapeHtml(this.homeViewConfig.logoUrl)}" alt="" class="rag-home-logo" />
        ` : ''}
        <h2 class="rag-home-greeting">${this.escapeHtml(this.homeViewConfig.greeting)}</h2>
        ${bookmarksHtml}
        ${categoriesHtml}
        ${startChatHtml}
      </div>
      ${this.config.showPoweredBy ? `
        <div class="rag-powered-by">
          Powered by <a href="https://ragwidget.com" target="_blank" rel="noopener">RAG Widget</a>
        </div>
      ` : ''}
    `;

    // Bind event listeners
    const closeBtn = div.querySelector('.rag-header-close')!;
    closeBtn.addEventListener('click', () => this.onClose());

    const startChatBtn = div.querySelector('.rag-home-start-chat');
    if (startChatBtn) {
      startChatBtn.addEventListener('click', () => this.onStartChat());
    }

    // Category buttons also start chat (can be enhanced to pass category context)
    const categoryBtns = div.querySelectorAll('.rag-home-category');
    categoryBtns.forEach(btn => {
      btn.addEventListener('click', () => this.onStartChat());
    });

    return div;
  }

  private escapeHtml(text: string): string {
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
  }

  setOpen(open: boolean): void {
    this.element.classList.toggle('open', open);
  }

  destroy(): void {
    this.element.remove();
  }
}
