import type { FieldObservation, GroupAssessment } from '../contracts/index.js';
import { parseAutocomplete } from './autocomplete.js';
import { classifyField, classifyGroup, contextFlags, type FieldFeatures, type GroupFeatures } from './classifier.js';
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
  /** The broker found at least one saved login that matches the frame URL. It
   * lets a lone identifier step count as identifier-first without identifier
   * evidence. The detector never calls the broker itself. */
  readonly savedLoginMatches?: boolean;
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

function shown(element: Element, allowLabelOpacity: boolean): boolean {
  if (!element.isConnected) return false;
  const view = element.ownerDocument.defaultView;
  if (!view) return false;
  const labels = isControl(element) ? Array.from(element.labels ?? []) : [];
  const labelShown = (label: Element): boolean => {
    if (!label.isConnected) return false;
    if (label.hasAttribute('hidden') || label.hasAttribute('inert') || label.getAttribute('aria-hidden') === 'true') return false;
    const labelStyle = view.getComputedStyle(label);
    return labelStyle.display !== 'none' && labelStyle.visibility !== 'hidden'
      && labelStyle.visibility !== 'collapse' && Number(labelStyle.opacity) !== 0;
  };
  const visited = new Set<Element>();
  for (let node: Element | null = element; node && visited.size < 48; node = composedParent(node)) {
    if (visited.has(node)) return false;
    visited.add(node);
    if (node.hasAttribute('hidden') || node.hasAttribute('inert') || node.getAttribute('aria-hidden') === 'true') return false;
    const style = view.getComputedStyle(node);
    if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') return false;
    if (Number(style.opacity) === 0) {
      // A floating-label animation may put opacity 0 on a wrapper strictly inside
      // the control's own visible label. When allowed, treat the control as a
      // visible-on-focus candidate; a fill must still focus it and re-check.
      const floating = allowLabelOpacity && labels.some((label) => label !== node && label.contains(node) && labelShown(label));
      if (!floating) return false;
    }
  }
  if (element.tagName === 'INPUT' && (element as HTMLInputElement).type === 'hidden') return false;
  return Array.from(element.getClientRects()).some((rect) => rect.width > 0 && rect.height > 0);
}

/** Strictly visible at collection time. */
function visible(element: Element): boolean {
  return shown(element, false);
}

/** Hidden only by an opacity-0 wrapper inside its own visible label. It is a
 * detection candidate, not visible. */
function visibleOnFocus(element: Element): boolean {
  return !shown(element, false) && shown(element, true);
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
    minLength: input && input.minLength >= 0 ? input.minLength : null,
    inputMode: input?.inputMode ?? '',
    pattern: input ? input.getAttribute('pattern') : null,
    formTypes: (element.getAttribute('data-form-type') ?? '').trim().toLowerCase().split(/\s+/).filter(Boolean),
  };
}

/** Order of the accessible name of a submit control for group context:
 * value (input) or own text (button), then aria-label, then the joined
 * text of aria-labelledby references, then title. Each part is capped at
 * 128 characters. Returns '' when every part is empty. Pure for unit tests. */
export function pickAccessibleSubmitName(primary: string, ariaLabel: string | null, labelledbyTexts: readonly string[], title: string | null): string {
  const cap = (value: string): string => value.slice(0, 128);
  if (primary.trim()) return cap(primary);
  if (ariaLabel !== null && ariaLabel.trim()) return cap(ariaLabel);
  const combined = labelledbyTexts.map((part) => part.trim()).filter((part) => part !== '').join(' ');
  if (combined.trim()) return cap(combined);
  if (title !== null && title.trim()) return cap(title);
  return '';
}

/** Accessible name of one submit control. Never reads the value of a
 * non-submit control: only <input type="submit"> contributes its value. */
function submitAccessibleName(element: Element): string {
  const primary = element.tagName === 'INPUT'
    ? (element as HTMLInputElement).value.slice(0, 128)
    : shortText(element).slice(0, 128);
  const ariaLabel = element.getAttribute('aria-label')?.slice(0, 128) ?? null;
  const scope = scopeFor(element);
  const labelledby: string[] = [];
  for (const id of (element.getAttribute('aria-labelledby') ?? '').trim().split(/\s+/).slice(0, 8)) {
    if (!id) continue;
    const referenced = scope.getElementById(id);
    if (referenced) {
      const text = shortText(referenced).slice(0, 128);
      if (text.trim()) labelledby.push(text);
    }
  }
  const title = element.getAttribute('title')?.slice(0, 128) ?? null;
  return pickAccessibleSubmitName(primary, ariaLabel, labelledby, title);
}

/** Text of the nearest h1-h4 before the container, inside the closest
 * ancestor at most 3 levels up that holds no other form. At most one
 * heading, capped at 128. A heading inside another form never counts. */
function nearbyHeading(container: Element): string | null {
  if (container.querySelector('h1,h2,h3,h4,legend')) return null;
  const containerForm = container.tagName === 'FORM' ? container as HTMLFormElement : container.closest('form');
  let ancestor = container.parentElement;
  for (let level = 0; level < 3 && ancestor; level++, ancestor = ancestor.parentElement) {
    let other = false;
    for (const form of Array.from(ancestor.querySelectorAll('form'))) {
      if (form === container || container.contains(form) || form.contains(container)) continue;
      other = true;
      break;
    }
    if (other) break;
    const before: Element[] = [];
    for (const heading of Array.from(ancestor.querySelectorAll('h1,h2,h3,h4'))) {
      if (container.contains(heading)) continue;
      if ((heading.compareDocumentPosition(container) & Node.DOCUMENT_POSITION_FOLLOWING) === 0) continue;
      const headingForm = heading.closest('form');
      if (headingForm && headingForm !== containerForm) continue;
      before.push(heading);
    }
    for (let index = before.length - 1; index >= 0; index--) {
      const text = shortText(before[index]!).slice(0, 128);
      if (text.trim()) return text;
    }
  }
  return null;
}

function groupFeatures(container: Element | Document | ShadowRoot): GroupFeatures {
  const text: string[] = [];
  const submitText: string[] = [];
  const submitSelector = 'button,input[type="submit" i],input[type="image" i],[role="button"]';
  let hasSubmit = false;
  if (container.nodeType === 1) {
    text.push(...naming(container as Element));
    if ((container as Element).tagName === 'BUTTON') {
      const name = shortText(container as Element);
      text.push(name);
      if (name.trim()) submitText.push(name);
    }
  }
  for (const element of Array.from(container.querySelectorAll('h1,h2,h3,h4,legend,button,[role="button"],input[type="submit"]')).slice(0, 16)) {
    if (element.tagName === 'BUTTON' && (element as HTMLButtonElement).type !== 'submit') continue;
    // No unrelated native form may supply a subgroup's context.
    if (container.nodeType === 1 && (container as Element).tagName !== 'FORM' && element.closest('form') && !(container as Element).closest('form')) continue;
    if (element.tagName === 'INPUT' || element.tagName === 'BUTTON' || element.getAttribute('role') === 'button') {
      hasSubmit = true;
      const name = submitAccessibleName(element);
      if (name.trim()) { text.push(name); submitText.push(name); }
    } else text.push(shortText(element));
  }
  if (container.nodeType === 1 && (container as Element).tagName === 'FORM') {
    // form.elements includes externally associated submitters. Read their
    // affordance only; detection must never invoke a submission.
    let examined = 0;
    for (const element of (container as HTMLFormElement).elements) {
      if (examined++ >= 512 || text.length >= 32) break;
      if (container.contains(element)) continue;
      if ((element.tagName === 'BUTTON' && (element as HTMLButtonElement).type === 'submit')
        || (element.tagName === 'INPUT' && (element as HTMLInputElement).type === 'submit')) {
        hasSubmit = true;
        const name = submitAccessibleName(element);
        if (name.trim()) { text.push(name); submitText.push(name); }
      }
    }
  }
  if (container.nodeType === 1) {
    const heading = nearbyHeading(container as Element);
    if (heading) text.push(heading);
  }
  if (container.nodeType === 11) text.push(...naming((container as ShadowRoot).host));
  // A lone formless identifier field may be grouped alone. Look a short way up
  // for its submit control so the lone-identifier rule can see it.
  if (!hasSubmit && container.nodeType === 1) {
    const containerForm = (container as Element).closest('form');
    let ancestor = (container as Element).parentElement;
    for (let level = 0; level < 3 && ancestor && ancestor.tagName !== 'HTML'; level++, ancestor = ancestor.parentElement) {
      for (const control of Array.from(ancestor.querySelectorAll(submitSelector)).slice(0, 24)) {
        if (control.tagName === 'BUTTON' && (control as HTMLButtonElement).type !== 'submit') continue;
        const controlForm = control.closest('form');
        if (containerForm && controlForm && controlForm !== containerForm) continue;
        hasSubmit = true;
        const name = submitAccessibleName(control);
        if (name.trim()) submitText.push(name);
        break;
      }
      if (hasSubmit) break;
    }
  }
  return { text, hasSubmit, submitText };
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

const singleDigitPatternAttr = (pattern: string | null): boolean =>
  pattern !== null && /^(?:\^)?(?:\\d|\[0-9\])(?:\{1\})?(?:\$)?$/u.test(pattern.trim());

/** Whether a control is a one-character OTP box. Non-boxes either break a run
 * (another visible control) or are ignored (hidden, invisible, submit/button). */
function slotRunKind(element: Element, role: { readonly semanticRole: string | null }, feature: FieldFeatures): 'box' | 'ignore' | 'break' {
  if (!isControl(element)) return visible(element) ? 'break' : 'ignore';
  if (!visible(element)) return 'ignore';
  if (element.tagName !== 'INPUT') return 'break';
  const input = element as HTMLInputElement;
  if (['hidden', 'submit', 'button', 'image', 'reset'].includes(input.type)) return 'ignore';
  if (!editable(element)) return 'break';
  if (!['text', 'tel', 'number', 'password'].includes(input.type)) return 'break';
  if (input.maxLength !== 1 && !singleDigitPatternAttr(input.getAttribute('pattern'))) return 'break';
  if (role.semanticRole !== null && role.semanticRole !== 'otp-slot') return 'break';
  return 'box';
}

/** OTP evidence other than mere numeric shape: sawf, weak code/token, or a
 * strong keyword/localized/autocomplete vote. */
function hasOtpEvidence(ids: readonly string[]): boolean {
  return ids.some((id) => id === 'sawf-otp' || id === 'otp-weak' || id === 'autocomplete-otp'
    || id.endsWith('-otp') || /\.otp$/u.test(id));
}

/** One collected control's role in the segmented-slot scan. */
export interface SlotRunEntry {
  readonly kind: 'box' | 'ignore' | 'break';
  readonly type?: string | undefined;
  readonly otpEvidence?: boolean | undefined;
  readonly shape?: boolean | undefined;
}

/** Group contiguous same-type boxes into runs of 4-10 and return the indices of
 * the single confirmed run. More than one confirmation is ambiguous (none). */
export function selectSlotRun(entries: readonly SlotRunEntry[], challenge: boolean): readonly number[] {
  const runs: { type: string; indices: number[] }[] = [];
  let current: { type: string; indices: number[] } | null = null;
  const close = (): void => { if (current) { runs.push(current); current = null; } };
  entries.forEach((entry, index) => {
    if (entry.kind === 'ignore') return;
    if (entry.kind === 'break') { close(); return; }
    const type = entry.type ?? 'text';
    if (current && current.type !== type) close();
    current ??= { type, indices: [] };
    current.indices.push(index);
  });
  close();
  const candidates = runs.filter((run) => run.indices.length >= 4 && run.indices.length <= 10);
  const onlyRun = candidates.length === 1;
  const confirmed = candidates.filter((run) => {
    if (run.indices.some((index) => entries[index]!.otpEvidence)) return true;
    const everyShape = run.indices.every((index) => entries[index]!.shape);
    return everyShape && (challenge || onlyRun);
  });
  return confirmed.length === 1 ? confirmed[0]!.indices : [];
}

/** Build slot-run entries from collected controls, then confirm one run. */
function confirmedSlotRun(elements: readonly Element[], features: readonly FieldFeatures[], roles: { readonly semanticRole: string | null; readonly featureIds: readonly string[] }[], context: GroupFeatures): readonly number[] {
  const entries: SlotRunEntry[] = elements.map((element, index) => {
    const kind = slotRunKind(element, roles[index]!, features[index]!);
    return {
      kind,
      type: kind === 'box' ? (element as HTMLInputElement).type : undefined,
      otpEvidence: hasOtpEvidence(roles[index]!.featureIds),
      shape: roles[index]!.featureIds.includes('otp-shape'),
    };
  });
  return selectSlotRun(entries, contextFlags(context).includes('challenge'));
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
    // A contiguous run of 4-10 one-character boxes is one segmented OTP.
    const slotIndices = new Set(confirmedSlotRun(grouped.fields, features, roles, context));
    const observations: FieldObservation[] = grouped.fields.map((element, index) => {
      const feature = features[index]!;
      const role = roles[index]!;
      const isSlot = slotIndices.has(index);
      return {
        handle: options.handleFor(element), rootHandle: options.rootHandleFor ? options.rootHandleFor(element) : options.handleFor(scopeFor(element)),
        nativeFormHandle: isControl(element) && element.form ? options.handleFor(element.form) : null,
        groupHandle, revision: options.revision,
        elementKind: element.tagName === 'INPUT' ? 'input' : element.tagName === 'TEXTAREA' ? 'textarea' : element.tagName === 'SELECT' ? 'select' : 'custom',
        inputType: feature.inputType, autocomplete: feature.autocomplete,
        featureIds: [...role.featureIds, ...(!isControl(element) ? ['unsupported-control'] : []), ...(isSlot ? ['segmented-otp'] : [])],
        roleScores: isSlot ? { ...role.roleScores, 'otp-slot': 100 } : role.roleScores,
        semanticRole: isSlot ? 'otp-slot' : role.semanticRole,
        editable: editable(element), visibleAtCollection: visible(element), ...(visibleOnFocus(element) ? { visibleOnFocus: true } : {}),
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
    const assessment = classifyGroup(mapped, { ...context, savedLoginMatches: options.savedLoginMatches === true });
    result.push(exhausted ? { ...assessment, selectedFlow: 'ambiguous', need: 'unknown', blockers: [...assessment.blockers, 'collection-budget-exceeded'] } : assessment);
  }
  return result;
}
