import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { renderMatches, type UiDocument, type UiElement, type UiEvent } from './matches-ui.js';
import {
  EMPTY_LINE, EXTENSION_VERSION, LOCKED_LINE, explain, matchesLine, parseMatchesReply,
  parsePopupActivate, parsePopupMatches, parsePopupOtpMatches, parseStatus,
} from './protocol.js';

class FakeElement implements UiElement {
  textContent: string | null = '';
  type?: string;
  tabIndex?: number;
  hidden?: boolean;
  readonly attributes = new Map<string, string>();
  children: FakeElement[] = [];
  focused = false;
  readonly listeners = new Map<string, ((event: UiEvent) => void)[]>();
  constructor(readonly tag: string, private readonly focusLog: FakeElement[]) {}
  /** Any use of innerHTML is a test failure. */
  set innerHTML(_value: string) { throw new Error('innerHTML must not be used'); }
  setAttribute(name: string, value: string): void { this.attributes.set(name, value); }
  append(...nodes: FakeElement[]): void { this.children.push(...nodes); }
  replaceChildren(...nodes: FakeElement[]): void { this.children = [...nodes]; }
  addEventListener(type: string, listener: (event: UiEvent) => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  focus(): void { this.focused = true; this.focusLog.push(this); }
  fire(type: string, event: Partial<UiEvent> = {}): { prevented: boolean } {
    const state = { prevented: false };
    const full: UiEvent = { isTrusted: true, preventDefault: () => { state.prevented = true; }, stopPropagation: () => {}, ...event };
    for (const listener of this.listeners.get(type) ?? []) listener(full);
    return state;
  }
}
function fakeDocument(): { document: UiDocument; focusLog: FakeElement[]; container: FakeElement } {
  const focusLog: FakeElement[] = [];
  return { document: { createElement: (tag) => new FakeElement(tag, focusLog) }, focusLog, container: new FakeElement('div', focusLog) };
}
const items = [{ id: 'id-1', name: 'Work account' }, { id: 'id-2', name: '<img src=x onerror=alert(1)>' }, { id: 'id-3', name: 'Personal' }];
function rowsOf(container: FakeElement): FakeElement[] { return container.children[0]!.children; }

test('locked, empty and error lines are exact', () => {
  assert.equal(LOCKED_LINE, 'Vault locked — click the Passman icon in the Dux bar');
  assert.equal(LOCKED_LINE.charCodeAt(13), 0x2014);
  assert.equal(matchesLine({ code: 'vault-locked' }), 'Vault locked — click the Passman icon in the Dux bar');
  assert.equal(matchesLine({ code: 'dux-unavailable' }), 'Passman approval is not available — start Dux Shell');
  assert.equal(matchesLine({ code: 'item-not-found' }), 'This item no longer matches this site');
  assert.equal(matchesLine({ items: [] }), 'No saved logins for this site');
  assert.equal(EMPTY_LINE, 'No saved logins for this site');
  assert.equal(matchesLine({ items }), null);
  assert.equal(explain('vault-locked'), LOCKED_LINE);
});

test('a locked reply draws exactly one line and no rows', () => {
  const { document, container } = fakeDocument();
  const rows = renderMatches(document, container, { code: 'vault-locked' }, { onPick: () => assert.fail('no pick'), onClose: () => {} });
  assert.equal(rows.length, 0);
  assert.equal(container.children.length, 1);
  assert.equal(container.children[0]!.textContent, LOCKED_LINE);
  assert.equal(container.children[0]!.children.length, 0);
});

test('an empty list draws the empty line', () => {
  const { document, container } = fakeDocument();
  renderMatches(document, container, { items: [] }, { onPick: () => {}, onClose: () => {} });
  assert.equal(container.children[0]!.textContent, EMPTY_LINE);
});

test('rows show names as text plus a title tooltip and carry no id or data attribute', () => {
  const { document, container } = fakeDocument();
  const rows = renderMatches(document, container, { items }, { onPick: () => {}, onClose: () => {}, subtitle: 'Login · example.com' });
  for (const [index, row] of (rows as FakeElement[]).entries()) {
    const icon = row.children[0]!;
    const body = row.children[1]!;
    const label = body.children[0]!;
    const subtitle = body.children[1]!;
    // The row icon is a glyph span; the name and subtitle are plain text.
    assert.equal(icon.tag, 'span');
    assert.equal(icon.attributes.get('aria-hidden'), 'true');
    assert.equal(label.textContent, items[index]!.name);
    assert.equal(subtitle.textContent, 'Login · example.com');
    // The accessible name and tooltip are exactly the row text, so a name
    // like "<img ...>" stays text and can never become markup.
    assert.equal(row.attributes.get('role'), 'option');
    assert.equal(row.attributes.get('aria-label'), items[index]!.name);
    assert.equal(row.attributes.get('title'), items[index]!.name);
    assert.equal(row.children.length, 2);
    assert.ok(![...row.attributes.keys()].some((key) => key === 'id' || key.startsWith('data-')));
  }
  assert.equal(rowsOf(container).length, 3);
});

test('click picks the item ID and ignores untrusted clicks', () => {
  const { document, container } = fakeDocument();
  const picked: string[] = [];
  renderMatches(document, container, { items }, { onPick: (id) => picked.push(id), onClose: () => {} });
  const rows = rowsOf(container);
  rows[1]!.fire('click', { isTrusted: false });
  assert.deepEqual(picked, []);
  rows[1]!.fire('click');
  assert.deepEqual(picked, ['id-2']);
});

test('keyboard: Up and Down move focus with wrap, Enter picks, Escape closes', () => {
  const { document, container, focusLog } = fakeDocument();
  const picked: string[] = [];
  let closed = 0;
  renderMatches(document, container, { items }, { onPick: (id) => picked.push(id), onClose: () => { closed++; } });
  const rows = rowsOf(container);
  assert.equal(focusLog.at(-1), rows[0]);
  assert.equal(rows[0]!.fire('keydown', { key: 'ArrowDown' }).prevented, true);
  assert.equal(focusLog.at(-1), rows[1]);
  rows[1]!.fire('keydown', { key: 'ArrowDown' });
  rows[2]!.fire('keydown', { key: 'ArrowDown' });
  assert.equal(focusLog.at(-1), rows[0], 'wraps to first');
  rows[0]!.fire('keydown', { key: 'ArrowUp' });
  assert.equal(focusLog.at(-1), rows[2], 'wraps to last');
  assert.equal(rows[2]!.fire('keydown', { key: 'Enter' }).prevented, true);
  assert.deepEqual(picked, ['id-3']);
  rows[2]!.fire('keydown', { key: 'Enter', isTrusted: false });
  assert.deepEqual(picked, ['id-3'], 'synthetic Enter is ignored');
  rows[0]!.fire('keydown', { key: 'Escape' });
  assert.equal(closed, 1);
  assert.deepEqual(picked, ['id-3']);
});

test('popup messages carry the context for later validation and require itemId to approve', () => {
  const context = { tabId: 1 };
  assert.equal(parsePopupMatches({ version: EXTENSION_VERSION, type: 'matches', context }), context);
  assert.throws(() => parsePopupMatches({ version: EXTENSION_VERSION, type: 'matches', context, itemId: 'x' }));
  const base = { version: EXTENSION_VERSION, type: 'activate', context, groupHandle: 'g' };
  assert.throws(() => parsePopupActivate(base));
  assert.equal(parsePopupActivate({ ...base, itemId: 'item-1' }).itemId, 'item-1');
  assert.throws(() => parsePopupActivate({ ...base, itemId: 'item-1', plan: {} }));
});

test('otp-matches popup message is parsed strictly like matches', () => {
  const context = { tabId: 2 };
  assert.equal(parsePopupOtpMatches({ version: EXTENSION_VERSION, type: 'otp-matches', context }), context);
  assert.throws(() => parsePopupOtpMatches({ version: EXTENSION_VERSION, type: 'otp-matches', context, itemId: 'x' }));
  assert.throws(() => parsePopupOtpMatches({ version: EXTENSION_VERSION, type: 'matches', context }));
});

test('worker replies are parsed strictly', () => {
  assert.deepEqual(parseMatchesReply({ items: [{ id: 'a', name: 'n' }] }), { items: [{ id: 'a', name: 'n' }] });
  assert.deepEqual(parseMatchesReply({ items: [] }), { items: [] });
  assert.deepEqual(parseMatchesReply({ code: 'vault-locked' }), { code: 'vault-locked' });
  assert.throws(() => parseMatchesReply({ status: 'abstained', reason: 'missing-permission' }));
  assert.throws(() => parseMatchesReply({ items: [{ id: 'a', name: 'n', password: 'p' }] }));
  assert.throws(() => parseMatchesReply({ items: [{ id: 'a', name: 'bad\r\nname' }] }));
  assert.throws(() => parseMatchesReply({ items: Array.from({ length: 65 }, (_, index) => ({ id: `${index}`, name: 'n' })) }));
  assert.throws(() => parseMatchesReply({ code: 'vault-locked', items: [] }));
});

test('list code never writes HTML and never persists names', () => {
  for (const file of ['matches-ui.ts', 'popup.ts', 'protocol.ts']) {
    const source = readFileSync(`src/extension/${file}`, 'utf8');
    assert.doesNotMatch(source, /innerHTML|outerHTML|insertAdjacentHTML|document\.write/, `${file} must not write HTML`);
    assert.doesNotMatch(source, /localStorage|sessionStorage|chrome\.storage|indexedDB|\bconsole\./, `${file} must not persist or log`);
    assert.doesNotMatch(source, /\.dataset\b|setAttribute\(\s*['"]data-/, `${file} must not put names in attributes`);
  }
  const worker = readFileSync('src/extension/background.ts', 'utf8');
  assert.doesNotMatch(worker, /\bconsole\./);
  // The only storage use in the worker is the local mapping repository.
  for (const line of worker.split('\n')) if (/storage/i.test(line)) assert.match(line, /mapping/i, 'worker storage is for mappings only');
});

test('explain appends the code to the fallback text', () => {
  assert.equal(explain('changed-group'), 'No fields were filled (changed-group). Refresh the form or select it again.');
  assert.equal(explain('partial'), 'Only part of the form was filled. Check it before continuing.');
});

test('empty vault values and the index build have exact texts', () => {
  assert.equal(explain('no-username'), 'This login has no username in the vault.');
  assert.equal(explain('no-password'), 'This login has no password in the vault.');
  assert.equal(explain('index-building'), 'The vault index is still building. Try again in a minute.');
  assert.equal(matchesLine({ code: 'index-building' }), 'The vault index is still building. Try again in a minute.');
  // The fill path shows a native error code as the reason of an abstained fill.
  assert.equal(explain('partial', 'no-password'), 'Only part of the form was filled (no-password). Check it before continuing.');
});

test('release-locked and no-TOTP codes have exact texts', () => {
  assert.equal(explain('locked'), 'Approval ended (sleep or broker restart). Select the login again.');
  assert.equal(explain('no-totp'), 'This login has no one-time code.');
});

test('match items keep hasTotp and the status keeps the PIN state', () => {
  assert.deepEqual(parseMatchesReply({ items: [{ id: 'a', name: 'n', hasTotp: true }] }), { items: [{ id: 'a', name: 'n', hasTotp: true }] });
  assert.deepEqual(parseMatchesReply({ items: [{ id: 'a', name: 'n', hasTotp: false }] }), { items: [{ id: 'a', name: 'n' }] });
  assert.equal(parseStatus({ available: true, locked: false, expiresAt: null, code: 'unlocked', pin: 'needed' }).pin, 'needed');
  assert.equal(parseStatus({ available: true, locked: true, expiresAt: null, code: 'vault-locked', pin: 'given' }).pin, 'given');
  assert.equal(parseStatus({ available: true, locked: false, expiresAt: null, code: 'unlocked' }).pin, undefined);
});
