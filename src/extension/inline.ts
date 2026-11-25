import { LOCKED_TEXT, explain, type Status } from './protocol.js';

/** The closed root is CSS encapsulation. It is never an approval surface. */
export class InlineControl {
  readonly host: HTMLElement;
  private readonly message: HTMLDivElement;
  private readonly button: HTMLButtonElement;
  private target: Element | null = null;
  constructor(private readonly document: Document, activate: () => void) {
    this.host = document.createElement('div');
    const root = this.host.attachShadow({ mode: 'closed' });
    const style = document.createElement('style');
    style.textContent = ':host{all:initial!important;position:fixed!important;inset:0!important;z-index:2147483647!important;pointer-events:none!important}div{position:fixed;right:16px;top:16px;max-width:300px;padding:10px 14px;border:1px solid #545454;border-radius:6px;background:#202124;color:#fff;font:14px/1.4 sans-serif;box-shadow:0 2px 8px #0006}button{position:fixed;width:30px;height:28px;border:1px solid #466747;border-radius:5px;background:#205b31;color:white;cursor:pointer;pointer-events:auto;font:18px sans-serif}button:focus-visible{outline:3px solid #89b4fa} [hidden]{display:none!important}';
    this.message = document.createElement('div');
    this.message.setAttribute('role', 'status');
    this.message.setAttribute('aria-live', 'polite');
    this.button = document.createElement('button');
    this.button.type = 'button';
    this.button.textContent = '⚿';
    this.button.title = 'Request password fill from the host';
    this.button.setAttribute('aria-label', 'Request password fill from the host');
    this.button.addEventListener('click', (event) => { if (event.isTrusted) activate(); });
    root.append(style, this.message, this.button);
    this.message.hidden = true;
    this.button.hidden = true;
    document.defaultView?.addEventListener('scroll', this.position, true);
    document.defaultView?.addEventListener('resize', this.position);
  }
  mount(): void { this.document.documentElement.append(this.host); }
  render(detected: boolean, status: Status, target: Element | null): void {
    this.target = target;
    this.message.hidden = !detected || !status.locked;
    this.message.textContent = LOCKED_TEXT;
    this.button.hidden = !detected || !status.available || !target;
    this.position();
  }
  result(code: string): void {
    this.message.textContent = explain(code);
    this.message.hidden = false;
  }
  destroy(): void {
    this.document.defaultView?.removeEventListener('scroll', this.position, true);
    this.document.defaultView?.removeEventListener('resize', this.position);
    this.host.remove();
    this.target = null;
  }
  private readonly position = (): void => {
    if (!this.target?.isConnected) { this.button.hidden = true; return; }
    const rect = this.target.getBoundingClientRect();
    // Place beside the field so the control does not cover its fill target.
    this.button.style.left = `${Math.max(0, Math.min(rect.right + 4, (this.document.defaultView?.innerWidth ?? 0) - 34))}px`;
    this.button.style.top = `${Math.max(0, rect.top)}px`;
  };
}
