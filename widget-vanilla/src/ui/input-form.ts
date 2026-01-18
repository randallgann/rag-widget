export class InputForm {
  private form: HTMLFormElement;
  private input: HTMLTextAreaElement;
  private button: HTMLButtonElement;
  private onSubmit: (message: string) => void;

  constructor(
    container: HTMLElement,
    placeholder: string,
    onSubmit: (message: string) => void
  ) {
    this.onSubmit = onSubmit;
    this.form = this.createElement(placeholder);
    this.input = this.form.querySelector('.rag-input')!;
    this.button = this.form.querySelector('.rag-send-btn')!;
    container.appendChild(this.form);
    this.setupListeners();
  }

  private createElement(placeholder: string): HTMLFormElement {
    const form = document.createElement('form');
    form.className = 'rag-input-form';
    form.innerHTML = `
      <textarea
        class="rag-input"
        placeholder="${this.escapeAttr(placeholder || 'Type a message...')}"
        rows="1"
      ></textarea>
      <button type="submit" class="rag-send-btn" aria-label="Send message">
        <svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">
          <path d="M2.01 21L23 12 2.01 3 2 10l15 2-15 2z"/>
        </svg>
      </button>
    `;
    return form;
  }

  private setupListeners(): void {
    this.form.addEventListener('submit', (e) => {
      e.preventDefault();
      this.submit();
    });

    this.input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        this.submit();
      }
    });

    // Auto-resize textarea
    this.input.addEventListener('input', () => {
      this.input.style.height = 'auto';
      this.input.style.height = Math.min(this.input.scrollHeight, 100) + 'px';
    });
  }

  private submit(): void {
    const message = this.input.value.trim();
    if (message) {
      this.onSubmit(message);
      this.input.value = '';
      this.input.style.height = 'auto';
    }
  }

  private escapeAttr(text: string): string {
    return text.replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  setDisabled(disabled: boolean): void {
    this.input.disabled = disabled;
    this.button.disabled = disabled;
  }

  focus(): void {
    setTimeout(() => this.input.focus(), 100);
  }
}
