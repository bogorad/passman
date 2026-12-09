import type { GroupSummary } from './protocol.js';

/** Facts that decide one automatic identifier fill. Gathered by the worker; the
 * decision itself is pure so every guard has a unit test. */
export interface AutoFillFacts {
  /** True in a private window. Auto-fill never runs there. */
  readonly privateContext: boolean;
  /** True when the frame origin equals the top origin (top-level or same-origin frame). */
  readonly sameOrigin: boolean;
  /** True when this document already had its one auto-fill attempt. */
  readonly done: boolean;
  readonly available: boolean;
  readonly locked: boolean;
  /** Number of saved logins the host reports for the frame URL. */
  readonly matchCount: number;
  /** The frame's selected group, or null when there is none. */
  readonly group: GroupSummary | null;
  /** Number of items in the host's fresh match list for this context. */
  readonly listedItems: number;
}

/** True only for an identifier-only step that shows real login evidence
 * (`autoFill`) with exactly one saved login, never in a private window, never a
 * second time for the same document, never a password step, and never a box
 * (newsletter, search, coupon and so on) that the detector excludes. */
export function decideAutoFill(facts: AutoFillFacts): boolean {
  if (facts.privateContext || facts.done) return false;
  // Never auto-fill a cross-origin embedded frame.
  if (!facts.sameOrigin) return false;
  if (!facts.available || facts.locked) return false;
  if (facts.matchCount !== 1 || facts.listedItems !== 1) return false;
  const group = facts.group;
  if (!group) return false;
  return group.flow === 'identifier-first' && group.identifier && !group.password && group.autoFill === true;
}
