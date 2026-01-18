export class ChatBubble {
  private element: HTMLButtonElement;
  private isOpen: boolean = false;
  private onClick: () => void;

  constructor(
    container: ShadowRoot,
    position: string,
    primaryColor: string,
    onClick: () => void
  ) {
    this.onClick = onClick;
    this.element = this.createElement(position, primaryColor);
    container.appendChild(this.element);
  }

  private createElement(position: string, primaryColor: string): HTMLButtonElement {
    const button = document.createElement('button');
    button.className = `rag-bubble ${position}`;
    button.style.setProperty('--rag-primary-color', primaryColor);
    button.setAttribute('aria-label', 'Open chat');
    button.innerHTML = `
      <svg class="chat-icon" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">
        <path d="M20 2H4c-1.1 0-2 .9-2 2v18l4-4h14c1.1 0 2-.9 2-2V4c0-1.1-.9-2-2-2zm0 14H6l-2 2V4h16v12z"/>
      </svg>
      <svg class="close-icon" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">
        <path d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/>
      </svg>
    `;
    button.addEventListener('click', () => this.onClick());
    return button;
  }

  setOpen(open: boolean): void {
    this.isOpen = open;
    this.element.classList.toggle('open', open);
    this.element.setAttribute('aria-label', open ? 'Close chat' : 'Open chat');
  }

  destroy(): void {
    this.element.remove();
  }
}
