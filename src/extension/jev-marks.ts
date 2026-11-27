/** Visible marks on the fields that Jev chose. The marks live in a closed shadow
 * root that the extension owns. They change no attribute of the page. */
export interface JevMark { readonly element: Element; readonly text: string }

export class JevMarks {
  readonly host: HTMLElement;
  private readonly root: ShadowRoot;
  private marks: readonly JevMark[] = [];

  constructor(private readonly document: Document) {
    this.host = document.createElement('div');
    this.root = this.host.attachShadow({ mode: 'closed' });
    const style = document.createElement('style');
    style.textContent = ':host{all:initial!important;position:fixed!important;inset:0!important;z-index:2147483646!important;pointer-events:none!important}.box{position:fixed;box-sizing:border-box;border:3px solid #f9a825;border-radius:4px;box-shadow:0 0 0 2px #0008}.tag{position:absolute;left:-3px;top:-24px;padding:2px 6px;border-radius:4px 4px 0 0;background:#f9a825;color:#202124;font:600 12px/1.4 sans-serif;white-space:nowrap}';
    this.root.append(style);
    document.defaultView?.addEventListener('scroll', this.position, true);
    document.defaultView?.addEventListener('resize', this.position);
  }
  mount(): void { this.document.documentElement.append(this.host); }
  /** Replace the marks. Each text is fixed local copy such as "Jev: field 2 = username". */
  show(marks: readonly JevMark[]): void {
    this.marks = marks;
    this.draw();
  }
  clear(): void { this.marks = []; this.draw(); }
  destroy(): void {
    this.document.defaultView?.removeEventListener('scroll', this.position, true);
    this.document.defaultView?.removeEventListener('resize', this.position);
    this.clear();
    this.host.remove();
  }
  private draw(): void {
    for (const old of Array.from(this.root.querySelectorAll('.box'))) old.remove();
    for (const mark of this.marks) {
      const box = this.document.createElement('div');
      box.className = 'box';
      const tag = this.document.createElement('span');
      tag.className = 'tag';
      tag.textContent = mark.text;
      box.append(tag);
      this.root.append(box);
    }
    this.position();
  }
  private readonly position = (): void => {
    const boxes = Array.from(this.root.querySelectorAll<HTMLElement>('.box'));
    this.marks.forEach((mark, index) => {
      const box = boxes[index];
      if (!box) return;
      if (!mark.element.isConnected) { box.hidden = true; return; }
      const rect = mark.element.getBoundingClientRect();
      box.hidden = rect.width === 0 && rect.height === 0;
      Object.assign(box.style, { left: `${rect.left - 3}px`, top: `${rect.top - 3}px`, width: `${rect.width + 6}px`, height: `${rect.height + 6}px` });
    });
  };
}
