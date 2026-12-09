import type { FieldObservation, FieldRole } from '../contracts/index.js';
import { exactOrigin, fieldFingerprint, parseRuleDefinition, type RuleDefinition } from '../rules/index.js';

/** Jev chooses input numbers. This module turns two chosen inputs into rule
 * definitions: the same format as a manual mapping. A rule holds a selector, a
 * fingerprint and a role. It never holds a value. */

export const JEV_RULE_PREFIX = 'jev-';
const YEAR_MS = 365 * 24 * 60 * 60 * 1000;
export type JevRole = Extract<FieldRole, 'username' | 'email-identifier' | 'current-password'>;

/** True for a rule that came from Jev. The Dux popup then says so. */
export const isJevRule = (definition: RuleDefinition): boolean => definition.id.startsWith(JEV_RULE_PREFIX);

const quote = (value: string): string | null => /[\u0000-\u001f\u007f]/.test(value) ? null : `"${value.replace(/["\\]/g, '\\$&')}"`;

/** A CSS selector that matches exactly this element in the document, or null. */
export function uniqueSelector(element: Element, document: Document): string | null {
  const unique = (selector: string): boolean => {
    try { return selector.length <= 256 && document.querySelectorAll(selector).length === 1 && document.querySelector(selector) === element; } catch { return false; }
  };
  const tag = element.localName;
  const attempts: string[] = [];
  if (element.id) attempts.push(`#${CSS.escape(element.id)}`);
  for (const attribute of ['name', 'autocomplete', 'placeholder', 'aria-label', 'type']) {
    const value = element.getAttribute(attribute);
    const quoted = value ? quote(value) : null;
    if (quoted) attempts.push(`${tag}[${attribute}=${quoted}]`);
  }
  const form = element.closest('form');
  for (const attempt of attempts) if (unique(attempt)) return attempt;
  if (form && form.id) {
    const scope = `#${CSS.escape(form.id)} `;
    for (const attempt of attempts.slice(element.id ? 1 : 0)) if (unique(scope + attempt)) return scope + attempt;
  }
  // Structural path, from the element up to the first unique tail.
  const parts: string[] = [];
  for (let node: Element | null = element; node && node !== document.documentElement; node = node.parentElement) {
    const siblings: Element[] = node.parentElement ? Array.from(node.parentElement.children).filter((child) => child.localName === node!.localName) : [];
    parts.unshift(siblings.length > 1 ? `${node.localName}:nth-of-type(${siblings.indexOf(node) + 1})` : node.localName);
    const selector = parts.join(' > ');
    if (unique(selector)) return selector;
    if (node.localName === 'body') break;
  }
  return null;
}

/** FNV-1a, 32 bit, twice with two seeds. Only a stable name. Not a secret. */
function stableId(text: string): string {
  let a = 0x811c9dc5, b = 0x01000193;
  for (let i = 0; i < text.length; i++) {
    a = Math.imul(a ^ text.charCodeAt(i), 0x01000193) >>> 0;
    b = Math.imul(b ^ text.charCodeAt(i), 0x811c9dc5) >>> 0;
  }
  return a.toString(16).padStart(8, '0') + b.toString(16).padStart(8, '0');
}

/** The scope path of a rule: the page path, when it can be written in the
 * normalized form that a rule needs. Otherwise there is no path scope. */
export function rulePath(pathname: string): string | null {
  if (!pathname.startsWith('/') || pathname.startsWith('//') || /[?#\\]/u.test(pathname)) return null;
  try { return new URL(pathname, 'https://scope.invalid').pathname === pathname ? pathname : null; } catch { return null; }
}

export interface JevRuleInput {
  readonly document: Document;
  readonly topOrigin: string;
  readonly frameOrigin: string;
  readonly pathname: string;
  readonly now: number;
  /** Observation before any rule is applied. The fingerprint comes from it. */
  readonly observe: (element: HTMLInputElement) => FieldObservation | undefined;
  readonly username: HTMLInputElement | null;
  readonly password: HTMLInputElement | null;
}

export interface JevRule { readonly definition: RuleDefinition; readonly element: HTMLInputElement; readonly role: JevRole }

/** A rule that can be stored: it has a page path other than the root. A rule
 * with no path, or with the root path, would apply to every page of the site,
 * and a rule that does not match blocks the groups of that page. */
export const persistable = (definition: RuleDefinition): boolean => definition.rule.pathPrefix !== undefined && definition.rule.pathPrefix !== '/';

/** Up to two rule definitions. A role that cannot be written as a valid rule is
 * left out. The ID depends on origin, frame, path and role, so a new answer for
 * the same page replaces the old rule. */
export function buildJevRules(input: JevRuleInput): JevRule[] {
  const top = exactOrigin(input.topOrigin);
  const frame = exactOrigin(input.frameOrigin);
  const path = rulePath(input.pathname);
  const result: JevRule[] = [];
  const roles: [HTMLInputElement | null, JevRole][] = [
    [input.username, input.username?.type === 'email' ? 'email-identifier' : 'username'],
    [input.password, 'current-password'],
  ];
  for (const [element, role] of roles) {
    if (!element) continue;
    const field = input.observe(element);
    const selector = uniqueSelector(element, input.document);
    const owner = element.form ? uniqueSelector(element.form, input.document) : null;
    if (!field || !selector || (element.form && !owner)) continue;
    const kind = role === 'current-password' ? 'password' : 'username';
    try {
      const definition = parseRuleDefinition({
        id: `${JEV_RULE_PREFIX}${kind}-${stableId(`${top}|${frame}|${path ?? ''}|${kind}`)}`,
        rule: { version: 1, exactOrigin: top, ...(frame === top ? {} : { frameOrigin: frame }), ...(path === null ? {} : { pathPrefix: path }),
          fieldFingerprint: fieldFingerprint(field), expectedRole: role, uniqueMatch: true,
          explanation: 'Field role chosen by Jev after a click. The fill still needs approval in Dux Shell.', expiresAt: input.now + YEAR_MS },
        selector, ownerSelector: owner, expectedFlow: null,
        fixtures: { positive: 'Jev chose this field', negative: 'Jev chose another field' }, reviewedAt: input.now, enabled: true,
      });
      result.push({ definition, element, role });
    } catch { /* A role that is not a valid rule is left out. */ }
  }
  return result;
}
