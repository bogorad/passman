import { MAX_JEV_INPUTS, type JevForm, type JevInput } from '../contracts/broker.js';

/** The Ask Jev payload builder. It runs in the content script, after a click in
 * the toolbar popup. It reads names and labels of the visible, editable inputs
 * of one frame. It never reads a field value. It never reads the URL or the
 * site name. The element handles stay here: the broker answers with numbers. */

export interface JevPayload {
  readonly form: JevForm;
  /** Index to element. Never leaves the content script. */
  readonly elements: ReadonlyMap<number, HTMLInputElement>;
}

const TEXT_TYPES = ['text', 'email', 'password', 'search', 'tel', 'url', 'number'];
/** Text inside these is not label text. A link, a button or a heading says what
 * the page wants, not what the field is. */
const SKIPPED = 'a,button,h1,h2,h3,h4,h5,h6,[role="button"],[role="link"],[role="heading"],script,style,select,textarea,input,svg,noscript';
const SEARCH_NAME = /(^|[^a-z])(search|query)([^a-z]|$)|^(q|s)$/i;
const CAPTCHA = /captcha/i;

/** Cut at a code point boundary so the UTF-8 size stays within the limit. */
export function clip(value: string, maxBytes: number): string {
  const text = value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  const encoder = new TextEncoder();
  if (encoder.encode(text).length <= maxBytes) return text;
  let out = '';
  let size = 0;
  for (const char of text) {
    const next = encoder.encode(char).length;
    if (size + next > maxBytes) break;
    out += char; size += next;
  }
  return out.trim();
}

/** Visible text of a node, without text inside links, buttons, headings and controls. */
function plainText(node: Node, budget = { left: 400 }): string {
  if (budget.left <= 0) return '';
  if (node.nodeType === 3) {
    const piece = (node.textContent ?? '').slice(0, budget.left);
    budget.left -= piece.length;
    return piece;
  }
  if (node.nodeType !== 1) return '';
  const element = node as Element;
  if (element.matches(SKIPPED) || element.hasAttribute('hidden') || element.getAttribute('aria-hidden') === 'true') return '';
  let out = '';
  for (let child = element.firstChild; child && budget.left > 0; child = child.nextSibling) out += ` ${plainText(child, budget)}`;
  return out;
}

const insideSkipped = (element: Element): boolean => element.closest(SKIPPED) !== null;

function isVisible(element: HTMLElement): boolean {
  if (!element.isConnected) return false;
  if (typeof element.checkVisibility === 'function' && !element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
  if (element.closest('[hidden],[inert],[aria-hidden="true"]')) return false;
  return Array.from(element.getClientRects()).some((rect) => rect.width > 0 && rect.height > 0);
}

function candidate(element: HTMLInputElement): boolean {
  const type = (element.getAttribute('type') ?? 'text').toLowerCase();
  const effective = TEXT_TYPES.includes(type) ? type : TEXT_TYPES.includes(element.type) && !element.hasAttribute('type') ? element.type : null;
  if (effective === null || element.disabled || element.readOnly) return false;
  return isVisible(element);
}

function submitText(control: Element): string {
  if (control.tagName === 'INPUT') return clip((control as HTMLInputElement).value, 100);
  return clip(plainTextAll(control), 100);
}
/** Text of a button. Unlike a label, the button's own text counts here. */
function plainTextAll(element: Element): string {
  let out = '';
  for (let child = element.firstChild; child; child = child.nextSibling) {
    if (child.nodeType === 3) out += ` ${child.textContent ?? ''}`;
    else if (child.nodeType === 1 && !(child as Element).matches('svg,script,style,[aria-hidden="true"]')) out += ` ${plainTextAll(child as Element)}`;
  }
  return out;
}

/** The text of the real submit control inside a container: a submit input or a
 * submit button first, then a button with no type, then an element with
 * role=button. An icon-only control has no text and is ignored. */
export function findSubmitText(container: ParentNode): string {
  const tiers = ['input[type="submit" i],button[type="submit" i]', 'button:not([type])', '[role="button"]'];
  for (const selector of tiers) {
    for (const control of Array.from(container.querySelectorAll(selector)).slice(0, 24)) {
      if (control instanceof HTMLElement && !isVisible(control)) continue;
      const text = submitText(control);
      if (text) return text;
    }
  }
  return '';
}

/** The lowest ancestor of the field that holds a submit control with text. */
function containerOf(field: HTMLInputElement): { element: Element; submit: string } | null {
  for (let node: Element | null = field.parentElement; node; node = node.parentElement) {
    const submit = findSubmitText(node);
    if (submit) return { element: node, submit };
    if (node === field.ownerDocument.body) break;
  }
  return null;
}

function labelFor(input: HTMLInputElement): string {
  const used = (text: string): string => clip(text, 200);
  for (const label of Array.from(input.labels ?? []).slice(0, 4)) {
    if (insideSkipped(label)) continue;
    const text = used(plainText(label));
    if (text) return text;
  }
  const ids = (input.getAttribute('aria-labelledby') ?? '').trim().split(/\s+/).slice(0, 4);
  const owner = input.getRootNode() as Document | ShadowRoot;
  for (const id of ids) {
    if (!id) continue;
    const referenced = owner.getElementById(id);
    if (!referenced || insideSkipped(referenced)) continue;
    const text = used(plainText(referenced));
    if (text) return text;
  }
  const cell = input.closest('td,th');
  const row = cell?.parentElement;
  if (cell && row?.tagName === 'TR' && row.parentElement?.tagName !== 'THEAD') {
    const previous = cell.previousElementSibling;
    if (previous && (previous.tagName === 'TD' || previous.tagName === 'TH') && !previous.querySelector('input,select,textarea,button')) {
      const text = used(plainText(previous));
      if (text) return text;
    }
  }
  // Short text just before the field, at the field, its parent, or its grandparent.
  let start: Element = input;
  for (let level = 0; level < 3 && start.parentElement && start.localName !== 'body'; level++, start = start.parentElement) {
    for (let sibling = start.previousSibling, steps = 0; sibling && steps < 4; sibling = sibling.previousSibling, steps++) {
      if (sibling.nodeType === 1 && (sibling as Element).matches('input,select,textarea,button,br,hr')) break;
      const text = used(plainText(sibling));
      if (text) return text.length <= 80 ? text : '';
    }
  }
  return '';
}

function titleOf(container: Element): string {
  const aria = container.getAttribute('aria-label');
  if (aria) return clip(aria, 200);
  const heading = container.querySelector('legend,h1,h2,h3,h4,[role="heading"]');
  return heading ? clip(plainTextAll(heading), 200) : '';
}

function flagsOf(input: HTMLInputElement): JevInput['flags'] {
  const flags: ('search' | 'captcha')[] = [];
  const own = `${input.name} ${input.id} ${input.getAttribute('role') ?? ''} ${input.getAttribute('aria-label') ?? ''} ${input.placeholder}`;
  if (input.type === 'search' || SEARCH_NAME.test(input.name) || SEARCH_NAME.test(input.id) || input.closest('[role="search"]') || /search/i.test(input.getAttribute('role') ?? '')) flags.push('search');
  let nearby = `${own} ${input.className}`;
  for (let node: Element | null = input.parentElement, level = 0; node && level < 3; node = node.parentElement, level++) nearby += ` ${node.id} ${node.className}`;
  if (CAPTCHA.test(nearby)) flags.push('captcha');
  return flags;
}

function describe(input: HTMLInputElement, index: number, inContainer: boolean): JevInput {
  const type = input.type === 'text' || !TEXT_TYPES.includes(input.type) ? 'text' : input.type;
  return {
    index, tag: 'input', type,
    name: clip(input.getAttribute('name') ?? '', 128), id: clip(input.id, 128),
    autocomplete: clip(input.getAttribute('autocomplete') ?? '', 128),
    placeholder: clip(input.getAttribute('placeholder') ?? '', 160),
    ariaLabel: clip(input.getAttribute('aria-label') ?? '', 160),
    label: labelFor(input), inContainer, flags: flagsOf(input),
  };
}

/** Build the payload for the frame. Returns null when there is no input. The
 * owned nodes (the extension's own controls) are skipped. */
export function buildJevPayload(document: Document, isOwned: (element: Element) => boolean = () => false): JevPayload | null {
  const all = Array.from(document.querySelectorAll('input')).filter((input): input is HTMLInputElement => !isOwned(input) && candidate(input));
  if (all.length === 0) return null;
  const password = all.find((input) => input.type === 'password');
  // With no password, an identifier-only step takes its title and submit text
  // from the identifier field's own container.
  const identifier = password ? null : all.find((input) => input.type !== 'password' && input.type !== 'search');
  const anchor = password ?? identifier ?? null;
  const container = anchor ? containerOf(anchor) : null;
  let scoped = all;
  let title = '';
  let submit = '';
  if (container) {
    scoped = all.filter((input) => container.element.contains(input));
    title = titleOf(container.element);
    submit = container.submit;
  }
  const inContainer = (input: HTMLInputElement): boolean => container
    ? true : password?.form != null && input.form === password.form;
  const chosen = scoped.slice(0, MAX_JEV_INPUTS);
  const elements = new Map<number, HTMLInputElement>();
  const inputs = chosen.map((input, position) => {
    elements.set(position + 1, input);
    return describe(input, position + 1, inContainer(input));
  });
  return { form: { title, submit, inputs }, elements };
}
