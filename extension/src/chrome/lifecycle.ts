import { RootRegistry } from "./roots.js";
import type { DiscoveryRoot, HandledNode, ShadowProbe } from "./roots.js";

export type InvalidationReason = "mutation" | "route" | "page-hidden" | "restored" | "disconnected" | "destroyed" | "retry";
export interface LifecycleSnapshot {
  readonly roots: readonly DiscoveryRoot[];
  readonly revision: number;
  readonly focusedElement: Element | null;
  readonly handleFor: (node: HandledNode) => string;
  readonly state: "active" | "stopped" | "destroyed";
  readonly pending: boolean;
  readonly scanStats: { readonly visited: number; readonly slices: number; readonly maxSliceVisits: number };
}
export interface LifecycleOptions {
  readonly document: Document;
  readonly onChange: (snapshot: LifecycleSnapshot) => void;
  readonly onInvalidate?: (reason: InvalidationReason) => void;
  readonly probeShadowRoot?: ShadowProbe;
}

const ATTRIBUTES = ["type", "name", "id", "autocomplete", "form", "disabled", "readonly", "hidden", "inert",
  "aria-hidden", "aria-label", "aria-labelledby", "aria-describedby", "role", "class", "style", "for", "slot",
  "placeholder", "title", "required", "maxlength", "minlength", "pattern", "inputmode", "action", "formaction"];
const CONTROL = "input,textarea,select,form,label,[role=form],[role=group],[role=dialog],[aria-labelledby]";
/** Elements whose presence or removal changes the structure a fill depends on. */
const STRUCTURE = "input,textarea,select,button,form,label,fieldset,legend,option,h1,h2,h3,h4,h5,h6,iframe,canvas[aria-label],[contenteditable],[role=textbox],[role=button],[role=form],[role=group],[role=dialog]";
/** A control that can carry a value. */
const FIELD = "input,textarea,select,option";
/** Elements whose text names a field. */
const NAMING = "label,legend,h1,h2,h3,h4,h5,h6";
/** A control that submits a form and is never a fill target. */
const isSubmitLike = (element: Element): boolean => {
  if (element.matches("button,[role=button]:not(fieldset,input,textarea,select)")) return true;
  if (element.localName !== "input") return false;
  return ["submit", "image", "button", "reset"].includes((element.getAttribute("type") ?? "text").toLowerCase());
};
/** Text attributes: an empty value and a missing attribute mean the same thing. Frameworks
 * write one and then the other. State attributes (disabled, hidden, type, name, and so on)
 * are never compared this way. */
const TEXT_ATTRIBUTES = new Set(["placeholder", "title", "aria-label"]);
const sameAttribute = (name: string, a: string | null, b: string | null): boolean =>
  TEXT_ATTRIBUTES.has(name) ? (a ?? "") === (b ?? "") : a === b;

/** True when an added or removed node can change the structure a fill depends on:
 * it is a field, control or landmark itself, holds one, or hosts a shadow root. */
const structural = (node: Node): boolean => {
  if (node.nodeType !== 1) return false;
  const element = node as Element;
  return element.matches(STRUCTURE) || element.querySelector(STRUCTURE) !== null || element.shadowRoot !== null;
};

export class DocumentLifecycle {
  private readonly document: Document;
  private readonly view: Window;
  private readonly registry: RootRegistry;
  private readonly observers = new Map<DiscoveryRoot, MutationObserver>();
  private readonly hydration = new Set<number>();
  private timer: number | null = null;
  private revision = 0;
  private state: LifecycleSnapshot["state"] = "stopped";
  private focusedElement: Element | null = null;
  private changed = false;
  private mounted = false;
  private awaitingRestore = false;
  private scanVisits = 0;
  private scanSlices = 0;
  private maxSliceVisits = 0;

  constructor(private readonly options: LifecycleOptions) {
    this.document = options.document;
    const view = this.document.defaultView;
    if (!view) throw new TypeError("document has no browsing context");
    this.view = view;
    this.registry = new RootRegistry(this.document, options.probeShadowRoot, (root) => this.observe(root));
  }

  start(): void {
    if (this.state === "destroyed") throw new Error("lifecycle destroyed");
    if (this.state === "active") return;
    this.state = "active";
    this.awaitingRestore = false;
    if (!this.mounted) {
      this.view.addEventListener("pagehide", this.onPageHide);
      this.view.addEventListener("pageshow", this.onPageShow);
      this.view.addEventListener("popstate", this.onRoute);
      this.view.addEventListener("hashchange", this.onRoute);
      this.mounted = true;
    }
    this.registry.add(this.document);
    this.changed = true;
    this.schedule();
    // Attaching a shadow root itself need not cause a light-DOM mutation.
    for (const delay of [50, 250, 1000]) {
      const id = this.view.setTimeout(() => {
        this.hydration.delete(id);
        if (this.state !== "active") return;
        this.registry.enqueue(this.document);
        this.schedule();
      }, delay);
      this.hydration.add(id);
    }
  }

  stop(reason: InvalidationReason = "disconnected"): void {
    if (this.state !== "active") return;
    this.state = "stopped";
    this.awaitingRestore = reason === "page-hidden";
    this.invalidate(reason);
    this.cleanupActive();
  }

  destroy(): void {
    if (this.state === "destroyed") return;
    this.stop("destroyed");
    this.state = "destroyed";
    this.view.removeEventListener("pagehide", this.onPageHide);
    this.view.removeEventListener("pageshow", this.onPageShow);
    this.view.removeEventListener("popstate", this.onRoute);
    this.view.removeEventListener("hashchange", this.onRoute);
    this.mounted = false;
  }

  snapshot(): LifecycleSnapshot {
    return { roots: this.registry.snapshot(), revision: this.revision, focusedElement: this.focusedElement,
      handleFor: this.registry.handleFor, state: this.state, pending: this.registry.pending,
      scanStats: { visited: this.scanVisits, slices: this.scanSlices, maxSliceVisits: this.maxSliceVisits } };
  }

  /** Consume queued mutations before any caller relies on a revision or handle. */
  flush(): LifecycleSnapshot {
    if (this.state !== "active") return this.snapshot();
    for (const observer of this.observers.values()) this.mutations(observer.takeRecords());
    const discovered = this.registry.discoverSlice();
    if (discovered.visited) {
      this.scanVisits += discovered.visited; this.scanSlices++;
      this.maxSliceVisits = Math.max(this.maxSliceVisits, discovered.visited);
    }
    if (discovered.newControls) this.invalidate("mutation");
    this.prune();
    if (this.registry.pending) this.schedule();
    return this.snapshot();
  }

  resolve(handle: string): Element | null {
    this.flush();
    return this.state === "active" ? this.registry.resolve(handle) : null;
  }

  /** Register the exact hint host before attaching it to the page. */
  own(node: Element): void { this.registry.own(node); }

  retry(): void {
    if (this.state !== "active") return;
    this.invalidate("retry");
    this.registry.enqueue(this.focusedElement ?? this.document);
    this.schedule();
  }

  /** The background calls this for webNavigation.onHistoryStateUpdated. */
  routeChanged(): void {
    if (this.state !== "active") return;
    this.invalidate("route");
    this.cleanupActive();
    this.registry.add(this.document);
    this.changed = true;
    this.schedule();
  }

  private readonly onRoute = (): void => this.routeChanged();
  private readonly onPageHide = (): void => this.stop("page-hidden");
  private readonly onPageShow = (event: PageTransitionEvent): void => {
    if (event.persisted && this.state !== "destroyed" && this.awaitingRestore) {
      this.invalidate("restored"); this.start();
    }
  };
  private readonly onFocus = (event: Event): void => {
    if (this.state !== "active") return;
    const path = event.composedPath();
    const first = path.find((node) => typeof (node as Node).nodeType === "number") as Node | undefined;
    if (first && this.registry.isOwned(first)) return;
    this.registry.discoverFromPath(path);
    const target = path.find((node) => (node as Node).nodeType === 1) as Element | undefined;
    this.focusedElement = target?.ownerDocument === this.document ? target : null;
    this.changed = true;
    this.schedule();
  };
  private readonly onSlot = (event: Event): void => {
    this.registry.discoverFromPath(event.composedPath());
    this.invalidate("mutation"); this.schedule();
  };

  private observe(root: DiscoveryRoot): void {
    if (this.state !== "active" || this.observers.has(root)) return;
    // The constructor comes from this frame's owner realm.
    const Observer = (this.view as Window & typeof globalThis).MutationObserver;
    const observer = new Observer((records) => this.mutations(records));
    observer.observe(root, { childList: true, subtree: true, attributes: true, attributeOldValue: true, attributeFilter: ATTRIBUTES, characterData: true });
    this.observers.set(root, observer);
    root.addEventListener("focusin", this.onFocus, true);
    root.addEventListener("pointerdown", this.onFocus, true);
    root.addEventListener("slotchange", this.onSlot, true);
    this.changed = true;
  }

  private mutations(records: readonly MutationRecord[]): void {
    if (this.state !== "active" || records.length === 0) return;
    let relevant = false, rescan = false;
    // The value of each attribute before the whole batch. A framework can write a value and
    // write it back inside one batch. Only a net change counts.
    const initial = new Map<Node, Map<string, string | null>>();
    for (const record of records) {
      if (record.type !== "attributes" || !record.attributeName) continue;
      let values = initial.get(record.target);
      if (!values) initial.set(record.target, values = new Map());
      if (!values.has(record.attributeName)) values.set(record.attributeName, record.oldValue);
    }
    for (const record of records) {
      if (this.registry.isOwned(record.target)) continue;
      if (record.type === "attributes" && record.attributeName && record.target.nodeType === 1) {
        const before = initial.get(record.target)?.get(record.attributeName);
        if (before !== undefined && sameAttribute(record.attributeName, (record.target as Element).getAttribute(record.attributeName), before)) continue;
      }
      const element = record.target.nodeType === 1 ? record.target as Element : record.target.parentElement;
      if (record.type === "childList") {
        if (![...record.addedNodes, ...record.removedNodes].some((node) => !this.registry.isOwned(node))) continue;
        let structured = false;
        for (const node of record.addedNodes) {
          if (this.registry.isOwned(node)) continue;
          if (structural(node)) structured = true;
          if (node.nodeType === 1) this.registry.enqueue(node);
        }
        // Existing targets can be removed and reinserted before this callback.
        for (const node of record.removedNodes) {
          if (this.registry.isOwned(node)) continue;
          if (this.registry.invalidateSubtree(node)) relevant = true;
          if (structural(node)) structured = true;
        }
        // A new control, a wrapper that holds one, a shadow host, a field or a
        // naming element can change what the fill targets. Text in a form message
        // (for example Gigya's "Este campo es obligatorio" span) only rescans.
        if (structured) relevant = true;
        else if (element && (element.matches(FIELD) || element.closest(NAMING) || this.registry.references(element, ["aria-labelledby"]))) relevant = true;
        else if (element && (element.matches(CONTROL) || element.closest("form,[role=form],[role=dialog]"))) {
          this.registry.enqueue(element);
          rescan = true;
        }
      } else if (record.type === "attributes" && element && (record.attributeName === "class" || record.attributeName === "style")) {
        // Class and style changes never cancel a fill. Live exposure checks run before each focus and write.
        // Rescan so newly shown fields are found.
        this.registry.enqueue(element);
        rescan = true;
      } else if (record.type === "attributes" && element && record.attributeName === "disabled" && isSubmitLike(element)) {
        // A site turns its submit control on and off while the user types; it is never a fill target.
        // Rescan so a newly enabled affordance is seen, but do not cancel the fill.
        this.registry.enqueue(element);
        rescan = true;
      } else if (record.type === "attributes" && element && (record.attributeName === "hidden" || record.attributeName === "inert")) {
        // An ancestor's visibility can invalidate a previously prepared target.
        if (this.registry.affectsTargets(element)) relevant = true;
        else if (element.matches(CONTROL) || element.closest("form,[role=form],[role=dialog]")) { this.registry.enqueue(element); rescan = true; }
      } else if (record.type === "attributes" && element && record.attributeName === "aria-describedby" && element.matches(FIELD)) {
        // The detector never reads aria-describedby, so new help text leaves the
        // fill targets and their names intact. Only rescan.
        this.registry.enqueue(element);
        rescan = true;
      } else if (record.type === "attributes" && element) {
        // A field, a control, a naming element or a referenced ARIA label can
        // change the target. Other attributes inside a form (an id or
        // aria-describedby on a message span) only rescan.
        if (element.matches(FIELD) || element.matches(STRUCTURE) || element.closest(NAMING) || this.registry.references(element, ["aria-labelledby"])) relevant = true;
        else if (element.matches(CONTROL) || element.closest("form,[role=form],[role=dialog]")) { this.registry.enqueue(element); rescan = true; }
      } else if (record.type === "characterData") {
        // Referenced ARIA text and headings can change a name. Other text inside a
        // form (a validation message) only rescans.
        if (element && (this.registry.references(element, ["aria-labelledby"]) || element.closest(NAMING))) relevant = true;
        else if (element && element.closest("form,[role=form],[role=dialog]")) { this.registry.enqueue(element); rescan = true; }
      }
    }
    if (relevant) this.invalidate("mutation");
    this.prune();
    if (relevant || rescan || this.registry.pending) this.schedule();
  }

  private invalidate(reason: InvalidationReason): void {
    this.revision++;
    this.changed = true;
    this.options.onInvalidate?.(reason);
  }

  private prune(): void {
    for (const [root, observer] of this.observers) {
      if (root !== this.document && (!root.isConnected || root.ownerDocument !== this.document)) {
        observer.disconnect(); this.removeRootListeners(root); this.observers.delete(root);
      }
    }
    this.registry.prune();
    if (this.focusedElement && (!this.focusedElement.isConnected || this.focusedElement.ownerDocument !== this.document)) this.focusedElement = null;
  }

  private schedule(): void {
    if (this.timer !== null || this.state !== "active") return;
    this.timer = this.view.setTimeout(() => {
      this.timer = null;
      this.flush();
      if (this.changed) {
        this.changed = false;
        this.options.onChange(this.snapshot());
      }
    }, 16);
  }

  private removeRootListeners(root: DiscoveryRoot): void {
    root.removeEventListener("focusin", this.onFocus, true);
    root.removeEventListener("pointerdown", this.onFocus, true);
    root.removeEventListener("slotchange", this.onSlot, true);
  }

  private cleanupActive(): void {
    if (this.timer !== null) this.view.clearTimeout(this.timer);
    this.timer = null;
    for (const timer of this.hydration) this.view.clearTimeout(timer);
    this.hydration.clear();
    for (const [root, observer] of this.observers) { observer.disconnect(); this.removeRootListeners(root); }
    this.observers.clear(); this.registry.clear(); this.focusedElement = null;
  }
}
