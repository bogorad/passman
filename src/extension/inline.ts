import { buttonVisible, explain, type MatchesReply, type Status } from './protocol.js';
import { renderMatches } from './matches-ui.js';

/** The closed root is CSS encapsulation. It is never an approval surface. */
export class InlineControl {
  readonly host: HTMLElement;
  private readonly message: HTMLDivElement;
  private readonly button: HTMLButtonElement;
  private readonly list: HTMLDivElement;
  private target: Element | null = null;
  private listOpen = false;
  /** `open` asks for the name list. `pick` starts approval for one item ID. */
  constructor(private readonly document: Document, open: () => void, private readonly pick: (itemId: string) => void) {
    this.host = document.createElement('div');
    const root = this.host.attachShadow({ mode: 'closed' });
    const style = document.createElement('style');
    style.textContent = ':host{all:initial!important;position:fixed!important;inset:0!important;z-index:2147483647!important;pointer-events:none!important}div{position:fixed;right:16px;top:16px;max-width:300px;padding:10px 14px;border:1px solid #545454;border-radius:6px;background:#202124;color:#fff;font:14px/1.4 sans-serif;box-shadow:0 2px 8px #0006}button.fill{position:fixed;width:30px;height:28px;border:1px solid #466747;border-radius:5px;background:#205b31;color:white;cursor:pointer;pointer-events:auto;font:18px sans-serif;padding:0}button:focus-visible{outline:3px solid #89b4fa}div.list{right:auto;top:auto;min-width:200px;padding:4px;pointer-events:auto}div.list p{margin:6px 8px}div.list [role=listbox]{position:static;display:flex;flex-direction:column;max-width:none;padding:0;border:0;box-shadow:none}div.list button{display:block;width:100%;text-align:left;padding:6px 10px;border:0;border-radius:4px;background:transparent;color:#fff;font:14px/1.4 sans-serif;cursor:pointer;overflow-wrap:anywhere}div.list button:hover,div.list button:focus{background:#35373b} [hidden]{display:none!important}';
    this.message = document.createElement('div');
    this.message.setAttribute('role', 'status');
    this.message.setAttribute('aria-live', 'polite');
    this.list = document.createElement('div');
    this.list.className = 'list';
    this.button = document.createElement('button');
    this.button.className = 'fill';
    this.button.type = 'button';
    this.button.textContent = '⚿';
    this.button.title = 'Choose a saved login to fill';
    this.button.setAttribute('aria-label', 'Choose a saved login to fill');
    this.button.setAttribute('aria-haspopup', 'listbox');
    this.button.addEventListener('click', (event) => {
      if (!event.isTrusted) return;
      if (this.listOpen) this.closeList(); else open();
    });
    root.append(style, this.message, this.list, this.button);
    this.message.hidden = true;
    this.list.hidden = true;
    this.button.hidden = true;
    document.defaultView?.addEventListener('scroll', this.position, true);
    document.defaultView?.addEventListener('resize', this.position);
    document.addEventListener('pointerdown', this.outside, true);
  }
  mount(): void { this.document.documentElement.append(this.host); }
  render(detected: boolean, status: Status, target: Element | null, count: number | null): void {
    this.target = target;
    this.button.hidden = !buttonVisible({ detected, hasTarget: target !== null, status, count });
    if (this.button.hidden) this.closeList();
    this.position();
  }
  /** `detail` is the reason code of a partial fill. */
  result(code: string, detail?: string): void {
    this.closeList();
    this.message.textContent = explain(code, detail);
    this.message.hidden = false;
  }
  /** Show names, or one status line. Names go in with textContent only and
   * are dropped on close. Nothing is stored. */
  showMatches(reply: MatchesReply): void {
    this.message.hidden = true;
    this.listOpen = true;
    this.list.hidden = false;
    renderMatches(this.document, this.list, reply, {
      onPick: (itemId) => { this.closeList(); this.pick(itemId); },
      onClose: () => { this.closeList(); this.button.focus(); },
    });
    this.position();
  }
  closeList(): void {
    this.listOpen = false;
    this.list.hidden = true;
    this.list.replaceChildren();
  }
  destroy(): void {
    this.document.defaultView?.removeEventListener('scroll', this.position, true);
    this.document.defaultView?.removeEventListener('resize', this.position);
    this.document.removeEventListener('pointerdown', this.outside, true);
    this.closeList();
    this.host.remove();
    this.target = null;
  }
  private readonly outside = (event: Event): void => {
    if (this.listOpen && event.target !== this.host) this.closeList();
  };
  private readonly position = (): void => {
    if (!this.target?.isConnected) { this.button.hidden = true; this.closeList(); return; }
    const rect = this.target.getBoundingClientRect();
    // Place beside the field so the control does not cover its fill target.
    this.button.style.left = `${Math.max(0, Math.min(rect.right + 4, (this.document.defaultView?.innerWidth ?? 0) - 34))}px`;
    this.button.style.top = `${Math.max(0, rect.top)}px`;
    // The list opens below the field.
    this.list.style.left = `${Math.max(0, Math.min(rect.left, (this.document.defaultView?.innerWidth ?? 0) - 240))}px`;
    this.list.style.top = `${Math.max(0, rect.bottom + 4)}px`;
  };
}
