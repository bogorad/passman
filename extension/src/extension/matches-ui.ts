import { matchesLine, type MatchesReply } from './protocol.js';

/** The few DOM members used here. Tests supply a small fake. */
export interface UiElement {
  textContent: string | null;
  type?: string;
  className?: string;
  tabIndex?: number;
  hidden?: boolean;
  setAttribute(name: string, value: string): void;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  append(...nodes: any[]): void;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  replaceChildren(...nodes: any[]): void;
  addEventListener(type: string, listener: (event: UiEvent) => void): void;
  focus(): void;
}
export interface UiEvent { readonly key?: string; readonly isTrusted: boolean; preventDefault(): void; stopPropagation(): void }
export interface UiDocument { createElement(tag: string): UiElement }

export interface ListOptions {
  /** Called with the picked item ID. Never receives a name. */
  readonly onPick: (itemId: string) => void;
  /** Called when the user presses Escape. */
  readonly onClose: () => void;
  /** Text put before each item name on its row. Default is no prefix. */
  readonly labelPrefix?: string;
  /** Line shown instead of the default empty line when the list has no items. */
  readonly emptyLine?: string;
  /** Row glyph: a key for a login, a clock for a one-time code, an account for
   * an identifier-only step. Default is a login key. */
  readonly icon?: 'login' | 'otp' | 'identifier';
  /** The second line under the name, for example "Login · example.com". */
  readonly subtitle?: string;
}

/** Draw a name list, or one status line, into `container`. Names are written
 * with textContent only. Nothing is stored: no attributes, no storage, no logs.
 * Returns the row buttons, in order. Pick events need a trusted user event. */
export function renderMatches(document: UiDocument, container: UiElement, reply: MatchesReply, options: ListOptions): readonly UiElement[] {
  const empty = 'items' in reply && reply.items.length === 0;
  const line = empty && options.emptyLine !== undefined ? options.emptyLine : matchesLine(reply);
  if (line !== null || !('items' in reply)) {
    const note = document.createElement('p');
    note.setAttribute('role', 'status');
    note.textContent = line ?? '';
    container.replaceChildren(note);
    return [];
  }
  const list = document.createElement('div');
  list.setAttribute('role', 'listbox');
  list.setAttribute('aria-label', 'Saved logins for this site');
  const rows = reply.items.map((item) => {
    const row = document.createElement('button');
    row.type = 'button';
    row.tabIndex = -1;
    row.setAttribute('role', 'option');
    row.className = options.labelPrefix ? 'option option-otp' : 'option option-login';
    const text = `${options.labelPrefix ?? ''}${item.name}`;
    // The full text is the tooltip, so a long name stays reachable after the
    // row truncates it with an ellipsis.
    row.setAttribute('title', text);
    // The accessible name stays exactly the row text so a screen reader (and
    // the behaviour tests) read the item, not the glyph and subtitle.
    row.setAttribute('aria-label', text);
    const icon = document.createElement('span');
    icon.className = `row-icon row-icon-${options.icon ?? 'login'}`;
    icon.setAttribute('aria-hidden', 'true');
    const body = document.createElement('span');
    body.className = 'row-text';
    const label = document.createElement('span');
    label.className = 'row-label';
    label.textContent = text;
    body.append(label);
    if (options.subtitle !== undefined && options.subtitle !== '') {
      const subtitle = document.createElement('span');
      subtitle.className = 'row-subtitle';
      subtitle.textContent = options.subtitle;
      subtitle.setAttribute('aria-hidden', 'true');
      body.append(subtitle);
    }
    row.append(icon, body);
    row.addEventListener('click', (event) => {
      if (!event.isTrusted) return;
      options.onPick(item.id);
    });
    return row;
  });
  const focusRow = (index: number): void => {
    rows.forEach((row, position) => row.setAttribute('aria-selected', position === index ? 'true' : 'false'));
    rows[index]?.focus();
  };
  rows.forEach((row, index) => row.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown') { event.preventDefault(); focusRow((index + 1) % rows.length); }
    else if (event.key === 'ArrowUp') { event.preventDefault(); focusRow((index + rows.length - 1) % rows.length); }
    else if (event.key === 'Home') { event.preventDefault(); focusRow(0); }
    else if (event.key === 'End') { event.preventDefault(); focusRow(rows.length - 1); }
    else if (event.key === 'Enter') {
      event.preventDefault(); event.stopPropagation();
      if (event.isTrusted) options.onPick(reply.items[index]!.id);
    } else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); options.onClose(); }
  }));
  list.append(...rows);
  container.replaceChildren(list);
  focusRow(0);
  return rows;
}
