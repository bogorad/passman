/** DOM identity stays in extension-private storage; never in page attributes. */
export type DiscoveryRoot = Document | ShadowRoot;
export type HandledNode = Element | DiscoveryRoot;
export type ShadowProbe = (host: Element) => ShadowRoot | null;
const SHADOW_HOSTS = new Set(["article", "aside", "blockquote", "body", "div", "footer", "h1", "h2", "h3", "h4", "h5", "h6", "header", "main", "nav", "p", "section", "span"]);

export function chromeShadowRoot(host: Element): ShadowRoot | null {
  if (host.shadowRoot) return host.shadowRoot;
  // Limit privileged probing to plausible custom-element hosts.
  if (host.namespaceURI !== "http://www.w3.org/1999/xhtml" || (!host.localName.includes("-") && !SHADOW_HOSTS.has(host.localName))) return null;
  try {
    return typeof chrome !== "undefined" && typeof chrome.dom?.openOrClosedShadowRoot === "function"
      ? chrome.dom.openOrClosedShadowRoot(host as HTMLElement) : null;
  } catch { return null; }
}

function composedParent(node: Node): Node | null {
  if (node.nodeType === 1) {
    const slot = (node as Element).assignedSlot;
    if (slot) return slot;
  }
  if (node.parentNode) return node.parentNode;
  return node.nodeType === 11 && "host" in node ? (node as ShadowRoot).host : null;
}

function ancestry(node: Node): Node[] {
  const result: Node[] = [];
  const seen = new Set<Node>();
  let parent = composedParent(node);
  while (parent && result.length < 128 && !seen.has(parent)) {
    result.push(parent);
    seen.add(parent);
    parent = composedParent(parent);
  }
  return result;
}

interface HandleEntry {
  readonly handle: string;
  readonly node: WeakRef<HandledNode>;
  readonly parents: readonly WeakRef<Node>[];
  readonly nativeOwner: WeakRef<Element> | null;
}

function nativeOwner(node: HandledNode): Element | null {
  return node.nodeType === 1 && "form" in node
    ? ((node as HTMLInputElement).form ?? null) : null;
}

export class RootRegistry {
  private byNode = new WeakMap<HandledNode, HandleEntry>();
  private byHandle = new Map<string, HandleEntry>();
  private readonly roots = new Set<DiscoveryRoot>();
  private readonly scans: { base: Node; walker: TreeWalker; first: boolean }[] = [];
  private queued = new WeakSet<Node>();
  private discoveredControls = new WeakSet<Element>();
  private readonly owned = new WeakSet<Node>();
  private readonly failedProbes = new WeakSet<Element>();
  private serial = 0;

  constructor(readonly document: Document, private readonly probe: ShadowProbe = chromeShadowRoot,
    private readonly onRoot: (root: DiscoveryRoot) => void = () => {}) {}

  own(node: Element): void { this.owned.add(node); }
  isOwned(node: Node): boolean {
    if (this.owned.has(node)) return true;
    return ancestry(node).some((parent) => this.owned.has(parent));
  }

  private rootFor(host: Element): ShadowRoot | null {
    if (this.failedProbes.has(host)) return null;
    try { return this.probe(host); }
    catch { this.failedProbes.add(host); return null; }
  }

  handleFor = (node: HandledNode): string => {
    const existing = this.byNode.get(node);
    if (existing && this.valid(existing, node)) return existing.handle;
    if (existing) this.byHandle.delete(existing.handle);
    const owner = nativeOwner(node);
    const entry: HandleEntry = {
      handle: `node-${++this.serial}`, node: new WeakRef(node),
      parents: ancestry(node).map((parent) => new WeakRef(parent)),
      nativeOwner: owner ? new WeakRef(owner) : null,
    };
    this.byNode.set(node, entry);
    this.byHandle.set(entry.handle, entry);
    return entry.handle;
  };

  resolve(handle: string): Element | null {
    const entry = this.byHandle.get(handle);
    const node = entry?.node.deref();
    if (!entry || !node || node.nodeType !== 1 || !this.valid(entry, node)) {
      this.byHandle.delete(handle);
      if (node) this.byNode.delete(node);
      return null;
    }
    return node as Element;
  }

  /** Even removal followed by reinsertion at the same place retires old targets. */
  invalidateSubtree(node: Node): boolean {
    let removed = false;
    for (const [handle, entry] of this.byHandle) {
      const target = entry.node.deref();
      if (target && (target === node || node.contains(target) || entry.parents.some((parent) => parent.deref() === node))) {
        this.byHandle.delete(handle); this.byNode.delete(target); removed = true;
      }
    }
    return removed;
  }

  affectsTargets(node: Node): boolean {
    for (const entry of this.byHandle.values()) {
      const target = entry.node.deref();
      if (target?.nodeType === 1 && (target === node || node.contains(target) || entry.parents.some((parent) => parent.deref() === node))) return true;
    }
    return false;
  }

  references(element: Element, attributes: readonly string[] = ["aria-labelledby", "aria-describedby"]): boolean {
    const ids = new Set<string>();
    let ancestor: Element | null = element;
    for (let depth = 0; ancestor && depth < 32; depth++, ancestor = ancestor.parentElement) {
      if (ancestor.id) ids.add(ancestor.id);
    }
    if (ids.size === 0) return false;
    for (const entry of this.byHandle.values()) {
      const node = entry.node.deref();
      if (!node || node.nodeType !== 1 || node.getRootNode() !== element.getRootNode()) continue;
      const control = node as Element;
      for (const attribute of attributes) {
        if ((control.getAttribute(attribute) ?? "").split(/\s+/).slice(0, 16).some((id) => ids.has(id))) return true;
      }
    }
    return false;
  }

  private valid(entry: HandleEntry, node: HandledNode): boolean {
    if (node !== this.document && (!node.isConnected || node.ownerDocument !== this.document)) return false;
    if (nativeOwner(node) !== (entry.nativeOwner?.deref() ?? null)) return false;
    const parents = ancestry(node);
    return parents.length === entry.parents.length && parents.every((parent, i) => entry.parents[i]?.deref() === parent);
  }

  add(root: DiscoveryRoot): boolean {
    if (this.roots.has(root) || this.isOwned(root) || (root !== this.document && root.ownerDocument !== this.document)) return false;
    this.roots.add(root);
    this.handleFor(root);
    this.onRoot(root);
    this.enqueue(root);
    return true;
  }

  /** A tree walker is advanced in bounded slices; no unrestricted querySelectorAll. */
  enqueue(base: Node): void {
    if (this.queued.has(base) || this.isOwned(base) || (base !== this.document && base.ownerDocument !== this.document)) return;
    if (this.scans.length >= 512) return; // A focused retry can recover a saturated subtree.
    this.queued.add(base);
    this.scans.push({ base, walker: this.document.createTreeWalker(base, 1, {
      acceptNode: (node) => this.isOwned(node) ? 2 : 1,
    }), first: true });
  }

  discoverSlice(maxNodes = 200, maxMilliseconds = 8): { visited: number; pending: boolean; newControls: boolean } {
    const deadline = performance.now() + maxMilliseconds;
    let visited = 0;
    let newControls = false;
    while (this.scans.length && visited < maxNodes && performance.now() < deadline) {
      const scan = this.scans[0]!;
      if (scan.base !== this.document && (!scan.base.isConnected || scan.base.ownerDocument !== this.document)) {
        this.scans.shift(); this.queued.delete(scan.base); continue;
      }
      const node = scan.first ? scan.base : scan.walker.nextNode();
      scan.first = false;
      if (!node) { this.scans.shift(); this.queued.delete(scan.base); continue; }
      visited++;
      if (node.nodeType !== 1) continue;
      const element = node as Element;
      if (element.matches("input,textarea,select") && !this.discoveredControls.has(element)) {
        this.discoveredControls.add(element);
        newControls = true;
      }
      const root = this.rootFor(element);
      if (root && root.host === element && root.ownerDocument === this.document) this.add(root);
    }
    this.prune();
    return { visited, pending: this.scans.length > 0, newControls };
  }

  discoverFromPath(path: readonly EventTarget[]): void {
    let localQueued = false;
    for (const target of path.slice(0, 128)) {
      if (typeof (target as Node).nodeType !== "number") continue;
      const node = target as Node;
      if (this.isOwned(node)) continue;
      if (node.ownerDocument !== this.document && node !== this.document) continue;
      if (node.nodeType === 11 && "host" in node) this.add(node as ShadowRoot);
      if (node.nodeType === 1) {
        const element = node as Element;
        const root = this.rootFor(element);
        if (root && root.host === element && root.ownerDocument === this.document) this.add(root);
        if (!localQueued) { this.enqueue(node); localQueued = true; }
      }
    }
  }

  prune(): DiscoveryRoot[] {
    const removed: DiscoveryRoot[] = [];
    for (const root of this.roots) {
      if (root !== this.document && (!root.isConnected || root.ownerDocument !== this.document)) { this.roots.delete(root); removed.push(root); }
    }
    for (const [handle, entry] of this.byHandle) {
      const node = entry.node.deref();
      if (!node || !this.valid(entry, node)) {
        this.byHandle.delete(handle);
        if (node) this.byNode.delete(node);
      }
    }
    return removed;
  }

  snapshot(): readonly DiscoveryRoot[] { return [...this.roots]; }
  get pending(): boolean { return this.scans.length > 0; }
  clear(): void {
    this.roots.clear(); this.scans.length = 0;
    this.queued = new WeakSet(); this.discoveredControls = new WeakSet(); this.byNode = new WeakMap(); this.byHandle.clear();
  }
}
