import type { FillAssignment } from "../contracts/index.js";

export type MutableControl = HTMLInputElement | HTMLTextAreaElement;

export function mutableControl(element: Element, assignment: FillAssignment): MutableControl | null {
  const realm = element.ownerDocument.defaultView;
  if (!realm) return null;
  if (element instanceof realm.HTMLTextAreaElement) return assignment.source === "username" ? element : null;
  if (!(element instanceof realm.HTMLInputElement)) return null;
  const allowed = assignment.source === "username" ? ["text", "email", "tel"] :
    assignment.source === "otp" ? ["text", "tel", "number", "password"] : ["text", "password"];
  return allowed.includes(element.type) ? element : null;
}

export function readValue(control: MutableControl): string {
  const realm = control.ownerDocument.defaultView!;
  const prototype = control instanceof realm.HTMLInputElement ? realm.HTMLInputElement.prototype : realm.HTMLTextAreaElement.prototype;
  const getter = Object.getOwnPropertyDescriptor(prototype, "value")?.get;
  if (!getter) throw new TypeError("native value getter unavailable");
  return getter.call(control) as string;
}

export function setNativeValue(control: MutableControl, value: string): void {
  const realm = control.ownerDocument.defaultView!;
  const prototype = control instanceof realm.HTMLInputElement ? realm.HTMLInputElement.prototype : realm.HTMLTextAreaElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
  if (!setter) throw new TypeError("native value setter unavailable");
  setter.call(control, value);
}

function parent(element: Element): Element | null {
  if (element.assignedSlot) return element.assignedSlot;
  if (element.parentElement) return element.parentElement;
  const root = element.getRootNode();
  return "host" in root ? (root as ShadowRoot).host : null;
}

export function frameExposureFailure(element: Element, isOwnedUI?: (element: Element) => boolean, verifyEmbedding?: () => boolean): string | null {
  let realm = element.ownerDocument.defaultView;
  if (!realm) return "stale-document";
  while (realm !== realm.top) {
    let frame: Element | null = null;
    try { frame = realm.frameElement; } catch { /* Cross-origin embedding needs adapter proof. */ }
    if (!frame) return verifyEmbedding?.() ? null : "unverified-frame-exposure";
    const failure = exposureFailure(frame, isOwnedUI);
    if (failure) return failure;
    realm = frame.ownerDocument.defaultView;
    if (!realm) return "stale-document";
  }
  return null;
}

/** Current exposure is an eligibility check, not proof that a site is trustworthy. */
export function exposureFailure(element: Element, isOwnedUI?: (element: Element) => boolean): string | null {
  const doc = element.ownerDocument;
  const realm = doc.defaultView;
  if (!realm || !element.isConnected) return "detached-control";
  const isControl = element instanceof realm.HTMLInputElement || element instanceof realm.HTMLTextAreaElement;
  if (!isControl && !(element instanceof realm.HTMLIFrameElement)) return "unsupported-control";
  if (isControl && (element.disabled || element.readOnly || element.matches(":disabled"))) return "ineligible-control";
  const rect = element.getBoundingClientRect();
  let left = Math.max(0, rect.left), right = Math.min(realm.innerWidth, rect.right);
  let top = Math.max(0, rect.top), bottom = Math.min(realm.innerHeight, rect.bottom);
  if (rect.width <= 1 || rect.height <= 1 || !element.getClientRects().length) return "hidden-control";
  const seen = new Set<Element>();
  let opacity = 1;
  for (let current: Element | null = element; current; current = parent(current)) {
    if (seen.has(current)) return "invalid-ancestry";
    seen.add(current);
    const style = realm.getComputedStyle(current);
    opacity *= Number(style.opacity);
    if (current.hasAttribute("hidden") || current.hasAttribute("inert") ||
        style.display === "none" || style.visibility !== "visible" ||
        opacity <= 0.05 || style.contentVisibility === "hidden") return "hidden-control";
    if (style.filter !== "none" || style.maskImage !== "none") return "filtered-control";
    // Arbitrary clip paths need a reviewed adapter; a rectangle alone cannot prove exposure.
    if (style.clipPath !== "none" || (style.clip !== "auto" && style.clip !== "")) return "clipped-control";
    if (current !== element) {
      const bounds = current.getBoundingClientRect();
      if (["hidden", "clip", "scroll", "auto"].includes(style.overflowX)) { left = Math.max(left, bounds.left); right = Math.min(right, bounds.right); }
      if (["hidden", "clip", "scroll", "auto"].includes(style.overflowY)) { top = Math.max(top, bounds.top); bottom = Math.min(bottom, bounds.bottom); }
    }
  }
  if (right - left <= 1 || bottom - top <= 1) return "offscreen-or-clipped-control";
  const labels = isControl ? Array.from(element.labels ?? []) : [];
  const root = element.getRootNode();
  const scope = "elementsFromPoint" in root ? root as Document | ShadowRoot : doc;
  const points = [[0.5, 0.5], [0.2, 0.2], [0.8, 0.2], [0.2, 0.8], [0.8, 0.8]] as const;
  for (const [x, y] of points) {
    const hits = scope.elementsFromPoint(left + (right - left) * x, top + (bottom - top) * y);
    const first = hits.find(hit => !isOwnedUI?.(hit));
    if (first && (first === element || element.contains(first) || labels.some(label => label === first || label.contains(first)))) return null;
  }
  return "occluded-control";
}
