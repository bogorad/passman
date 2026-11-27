import type { FieldObservation, GroupAssessment } from '../contracts/index.js';
import { parseAutocomplete } from './autocomplete.js';
import { classifyField, classifyGroup, type FieldFeatures, type GroupFeatures } from './classifier.js';
import { fieldRoleCompatible } from '../rules/site-rules.js';

export interface CollectorOptions {
  readonly roots: readonly (Document | ShadowRoot)[];
  readonly revision: number;
  readonly handleFor: (node: Element | Document | ShadowRoot) => string;
  readonly rootHandleFor?: (element: Element) => string;
  readonly focusedElement?: Element | null;
  readonly maxControls?: number;
  /** Already-scoped, uniquely resolved user/site rule. The collector preserves
   * all live identities and eligibility; the rule supplies only role evidence. */
  readonly mapField?: (field: FieldObservation) => FieldObservation;
}

type Control = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
const controlsSelector = 'input,textarea,select,[contenteditable="true"],[role="textbox"],canvas[aria-label]';
const semanticContainer = 'fieldset,section,article,[role="dialog"],[role="form"],[role="group"]';
const isControl = (element: Element): element is Control => ['INPUT', 'TEXTAREA', 'SELECT'].includes(element.tagName);

/** Read at most 512 characters from 48 nodes; never read a control value. */
function shortText(element: Element): string {
  const pending: Node[] = [element];
  let text = '';
  let examined = 0;
  while (pending.length && text.length < 512 && examined++ < 48) {
    const node = pending.shift()!;
    if (node.nodeType === 3) text += ` ${node.textContent?.slice(0, 512 - text.length) ?? ''}`;
    else if (node.nodeType === 1 && !['INPUT', 'TEXTAREA', 'SELECT', 'SCRIPT', 'STYLE'].includes((node as Element).tagName)) {
      for (let child = node.firstChild; child && pending.length < 48; child = child.nextSibling) pending.push(child);
    }
  }
  return text.trim();
}

function scopeFor(element: Element): Document | ShadowRoot {
  const root = element.getRootNode();
  return root.nodeType === 9 || root.nodeType === 11 ? root as Document | ShadowRoot : element.ownerDocument;
}

/** Tree-scoped IDs prevent duplicate IDs in different roots changing a role. */
function naming(element: Element): string[] {
  const labels: string[] = [];
  if (isControl(element)) {
    for (const label of Array.from(element.labels ?? []).slice(0, 8)) labels.push(shortText(label));
  }
  const aria = element.getAttribute('aria-label');
  if (aria) labels.push(aria.slice(0, 512));
  const scope = scopeFor(element);
  for (const id of (element.getAttribute('aria-labelledby') ?? '').trim().split(/\s+/).slice(0, 8)) {
    if (!id) continue;
    const referenced = scope.getElementById(id);
    if (referenced) labels.push(shortText(referenced));
  }
  return labels;
}

/** Previous table cell in the same row, for fields with no native or ARIA label.
 * The cell must hold no form control, the field's own cell must hold no other
 * visible control, and header-section rows are skipped. Text is capped at 128. */
function rowLabel(element: Element): string[] {
  if (!isControl(element) || (element.tagName === 'INPUT' && (element as HTMLInputElement).type === 'hidden')) return [];
  const cell = element.closest('td,th');
  const row = cell?.parentElement;
  if (!cell || !row || row.tagName !== 'TR' || row.parentElement?.tagName === 'THEAD') return [];
  const own = Array.from(cell.querySelectorAll('input,select,textarea,button'))
    .filter((control) => !(control.tagName === 'INPUT' && (control as HTMLInputElement).type === 'hidden'));
  if (own.length !== 1) return [];
  const previous = cell.previousElementSibling;
  if (!previous || !['TD', 'TH'].includes(previous.tagName) || previous.querySelector('input,select,textarea,button')) return [];
  const text = shortText(previous).slice(0, 128);
  return text ? [text] : [];
}

/** Follow assigned slots without inventing native form associations. */
export function composedParent(element: Element): Element | null {
  if (element.assignedSlot) return element.assignedSlot;
  if (element.parentElement) return element.parentElement;
  const root = element.getRootNode();
  return root.nodeType === 11 && 'host' in root ? (root as ShadowRoot).host : null;
}

function visible(element: Element): boolean {
  if (!element.isConnected) return false;
  const view = element.ownerDocument.defaultView;
  if (!view) return false;
  const visited = new Set<Element>();
  for (let node: Element | null = element; node && visited.size < 48; node = composedParent(node)) {
    if (visited.has(node)) return false;
    visited.add(node);
    if (node.hasAttribute('hidden') || node.hasAttribute('inert') || node.getAttribute('aria-hidden') === 'true') return false;
    const style = view.getComputedStyle(node);
    if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse' || Number(style.opacity) === 0) return false;
  }
  if (element.tagName === 'INPUT' && (element as HTMLInputElement).type === 'hidden') return false;
  return Array.from(element.getClientRects()).some((rect) => rect.width > 0 && rect.height > 0);
}

function editable(element: Element): boolean {
  if (!isControl(element) || element.tagName === 'SELECT') return false;
  if (element.matches(':disabled') || ('readOnly' in element && element.readOnly)) return false;
  if (element.tagName === 'INPUT' && !['text', 'email', 'password', 'search', 'tel', 'url', 'number'].includes((element as HTMLInputElement).type)) return false;
  const visited = new Set<Element>();
  for (let node: Element | null = element; node && visited.size < 48; node = composedParent(node)) {
    if (visited.has(node) || node.hasAttribute('inert')) return false;
    visited.add(node);
  }
  return true;
}

function fieldFeatures(element: Element, rootControls: ReadonlyMap<Document | ShadowRoot, readonly Element[]>): FieldFeatures {
  const labels = naming(element);
  const identifiers = [element.getAttribute('id') ?? '', element.getAttribute('name') ?? ''];
  const hints = [element.getAttribute('placeholder') ?? '', element.getAttribute('title') ?? ''];
  const rowLabels = labels.some((label) => label.trim()) ? [] : rowLabel(element);
  const root = scopeFor(element);
  if (root.nodeType === 11 && (rootControls.get(root)?.length ?? 0) === 1) {
    const host = (root as ShadowRoot).host;
    labels.push(...naming(host));
    identifiers.push(host.getAttribute('name') ?? '', host.id);
    hints.push(host.getAttribute('placeholder') ?? '', host.getAttribute('title') ?? '');
    for (const slot of Array.from(root.querySelectorAll('slot')).slice(0, 8)) {
      for (const assigned of slot.assignedElements({ flatten: true }).slice(0, 8)) {
        if (assigned.tagName === 'LABEL') labels.push(shortText(assigned));
      }
    }
  }
  const input = element.tagName === 'INPUT' ? element as HTMLInputElement : null;
  return {
    autocomplete: parseAutocomplete(element.getAttribute('autocomplete')),
    inputType: input?.type ?? null,
    labels, identifiers, hints, rowLabels,
    maxLength: input && input.maxLength >= 0 ? input.maxLength : null,
    inputMode: input?.inputMode ?? '',
  };
}

function groupFeatures(container: Element | Document | ShadowRoot): GroupFeatures {
  const text: string[] = [];
  if (container.nodeType === 1) {
    text.push(...naming(container as Element));
    if ((container as Element).tagName === 'BUTTON') text.push(shortText(container as Element));
  }
  for (const element of Array.from(container.querySelectorAll('h1,h2,h3,h4,legend,button,[role="button"],input[type="submit"]')).slice(0, 16)) {
    if (element.tagName === 'BUTTON' && (element as HTMLButtonElement).type !== 'submit') continue;
    // No unrelated native form may supply a subgroup's context.
    if (container.nodeType === 1 && (container as Element).tagName !== 'FORM' && element.closest('form') && !(container as Element).closest('form')) continue;
    text.push(element.tagName === 'INPUT' ? (element as HTMLInputElement).value.slice(0, 128) : element.getAttribute('role') === 'button' ? shortText(element).slice(0, 128) : shortText(element));
  }
  if (container.nodeType === 1 && (container as Element).tagName === 'FORM') {
    // form.elements includes externally associated submitters. Read their
    // affordance only; detection must never invoke a submission.
    let examined = 0;
    for (const element of (container as HTMLFormElement).elements) {
      if (examined++ >= 512 || text.length >= 32) break;
      if (container.contains(element)) continue;
      if (element.tagName === 'BUTTON' && (element as HTMLButtonElement).type === 'submit') text.push(shortText(element));
      else if (element.tagName === 'INPUT' && (element as HTMLInputElement).type === 'submit') text.push((element as HTMLInputElement).value.slice(0, 128));
    }
  }
  if (container.nodeType === 11) text.push(...naming((container as ShadowRoot).host));
  return { text };
}

/** True when `node` holds a visible form control or button besides `element`. */
function hasOtherControl(node: Element, element: Element): boolean {
  const selector = 'input:not([type="hidden"]),textarea,select,button,[contenteditable="true"],[role="textbox"],[role="button"],canvas[aria-label]';
  return Array.from(node.querySelectorAll(selector)).some((candidate) => candidate !== element);
}

function ownerlessContainer(element: Element, all: readonly Element[]): Element | Document | ShadowRoot {
  const visited = new Set<Element>();
  let fallback: Element | null = null;
  let lonely: Element | null = null;
  for (let node = composedParent(element), depth = 0; node && depth < 6; node = composedParent(node), depth++) {
    if (visited.has(node) || ['BODY', 'HTML', 'FORM'].includes(node.tagName)) break;
    visited.add(node);
    // A fieldset, section or group that holds only this control is a styling wrapper
    // (React Native Web wraps every input). Climb past it within the level limit.
    if (node.matches('fieldset,section,[role="group"]') && !hasOtherControl(node, element)) { lonely ??= node; continue; }
    if (node.matches(semanticContainer)) return node;
    const members = all.filter((candidate) => node!.contains(candidate) && !(isControl(candidate) && candidate.form));
    if (members.length >= 2 && members.length <= 16) { fallback = node; break; }
    fallback ??= node;
  }
  if (fallback) return fallback;
  if (lonely) return lonely;
  const root = scopeFor(element);
  return root.nodeType === 11 ? root as ShadowRoot : element;
}

/** One collector for production and tests. Identities are supplied by the
 * document lifecycle; this function keeps no cross-document state. */
export function collectDocument(document: Document, options: CollectorOptions): GroupAssessment[] {
  const controls: Element[] = [];
  const seen = new Set<Element>();
  const rootControls = new Map<Document | ShadowRoot, Element[]>();
  const budget = Math.min(Math.max(options.maxControls ?? 512, 1), 2048);
  let exhausted = false;
  for (const root of options.roots) {
    if (root !== document && ((root as ShadowRoot).host.ownerDocument !== document || !(root as ShadowRoot).host.isConnected)) continue;
    const local: Element[] = [];
    for (const element of root.querySelectorAll(controlsSelector)) {
      if (element.ownerDocument !== document || seen.has(element)) continue;
      if (controls.length >= budget) { exhausted = true; break; }
      seen.add(element);
      controls.push(element);
      local.push(element);
    }
    rootControls.set(root, local);
  }
  const metadata = new Map(controls.map((element) => [element, fieldFeatures(element, rootControls)]));
  const nativeMembers = new Map<HTMLFormElement, Element[]>();
  for (const element of controls) {
    if (isControl(element) && element.form) {
      const members = nativeMembers.get(element.form) ?? [];
      members.push(element);
      nativeMembers.set(element.form, members);
    }
  }
  const grouping = new Map<string, { container: Element | Document | ShadowRoot; fields: Element[] }>();
  for (const element of controls) {
    const owner = isControl(element) ? element.form : null;
    let container: Element | Document | ShadowRoot = owner ?? ownerlessContainer(element, controls);
    if (owner) {
      const members = nativeMembers.get(owner)!;
      const sections = new Set(members.map((field) => field.closest(semanticContainer)).filter((section) => section && owner.contains(section)));
      const section = element.closest(semanticContainer);
      if (sections.size > 1 && section && owner.contains(section)) container = section;
    }
    const sectionName = metadata.get(element)!.autocomplete.section;
    const handle = options.handleFor(container);
    const key = sectionName ? `${handle}/${sectionName}` : handle;
    const grouped = grouping.get(key) ?? { container, fields: [] };
    grouped.fields.push(element);
    grouping.set(key, grouped);
  }
  const result: GroupAssessment[] = [];
  for (const [groupHandle, grouped] of grouping) {
    const context = groupFeatures(grouped.container);
    const features = grouped.fields.map((element) => metadata.get(element)!);
    const roles = features.map((feature) => classifyField(feature, context));
    // A coherent one-character component is one OTP, even when only its first
    // slot carries autocomplete. Context cannot turn postal/payment slots into OTP.
    const isSlots = [4, 6, 8].includes(features.length) && features.every((feature) => feature.maxLength === 1)
      && roles.some((role) => role.semanticRole === 'otp-slot')
      && roles.every((role) => !role.semanticRole || role.semanticRole === 'otp-slot');
    const observations: FieldObservation[] = grouped.fields.map((element, index) => {
      const feature = features[index]!;
      const role = roles[index]!;
      return {
        handle: options.handleFor(element), rootHandle: options.rootHandleFor ? options.rootHandleFor(element) : options.handleFor(scopeFor(element)),
        nativeFormHandle: isControl(element) && element.form ? options.handleFor(element.form) : null,
        groupHandle, revision: options.revision,
        elementKind: element.tagName === 'INPUT' ? 'input' : element.tagName === 'TEXTAREA' ? 'textarea' : element.tagName === 'SELECT' ? 'select' : 'custom',
        inputType: feature.inputType, autocomplete: feature.autocomplete,
        featureIds: [...role.featureIds, ...(!isControl(element) ? ['unsupported-control'] : []), ...(isSlots ? ['segmented-otp'] : [])],
        roleScores: isSlots ? { ...role.roleScores, 'otp-slot': 100 } : role.roleScores,
        semanticRole: isSlots ? 'otp-slot' : role.semanticRole,
        editable: editable(element), visibleAtCollection: visible(element),
        emptyAtCollection: isControl(element) ? element.value.length === 0 : true,
        requiredByMarkup: isControl(element) && element.required,
      };
    });
    const mapped = options.mapField ? observations.map((field) => {
      const target = options.mapField!(field);
      if (target.semanticRole && !fieldRoleCompatible(field, target.semanticRole)) {
        return { ...field, semanticRole: null, featureIds: [...field.featureIds, 'contradictory-semantics'] };
      }
      return { ...field, semanticRole: target.semanticRole, roleScores: target.roleScores,
        featureIds: [...new Set([...field.featureIds, ...target.featureIds])] };
    }) : observations;
    const assessment = classifyGroup(mapped, context);
    result.push(exhausted ? { ...assessment, selectedFlow: 'ambiguous', need: 'unknown', blockers: [...assessment.blockers, 'collection-budget-exceeded'] } : assessment);
  }
  return result;
}
