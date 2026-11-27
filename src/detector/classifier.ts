import type { AutocompleteMetadata, AuthFlow, CredentialNeed, FieldObservation, FieldRole, FillAssignment, FillOperation, GroupAssessment } from '../contracts/index.js';
import { normalizeText } from './autocomplete.js';
import { localizedRoleEvidence } from '../rules/localization.js';

/** All text remains local to collection. Returned evidence contains only codes. */
export interface FieldFeatures {
  readonly autocomplete: AutocompleteMetadata;
  readonly inputType: string | null;
  readonly labels: readonly string[];
  readonly identifiers: readonly string[];
  readonly hints: readonly string[];
  /** Text of the previous table cell in the same row. The collector fills it only when the field has no native or ARIA label. */
  readonly rowLabels?: readonly string[];
  readonly maxLength: number | null;
  readonly inputMode: string;
}
export interface GroupFeatures {
  readonly text: readonly string[];
}
export interface RoleResult {
  readonly roleScores: Readonly<Partial<Record<FieldRole, number>>>;
  readonly semanticRole: FieldRole | null;
  readonly featureIds: readonly string[];
}

const matches = (text: string, pattern: RegExp): boolean => pattern.test(normalizeText(text));

/** JavaScript `\b` is ASCII-only: it never matches next to Cyrillic or accented
 * letters. Build whole-word patterns from Unicode lookarounds instead. */
const word = (source: string): RegExp => new RegExp(`(?<![\\p{L}\\p{N}])(?:${source})(?![\\p{L}\\p{N}])`, 'u');

const patterns: Readonly<Partial<Record<FieldRole, RegExp>>> = {
  username: word('user\\s*name|login\\s*(id|name)|account\\s*(id|name)|user\\s*id'),
  'email-identifier': word('e\\s*mail|email\\s*address'),
  'current-password': word('password|passphrase|passwd|pwd'),
  'new-password': word('(new|replacement)\\s*(account\\s*)?(password|passphrase)'),
  'confirm-new-password': word('(confirm|repeat|retype|re\\s*enter)\\s*(new\\s*)?(password|passphrase)'),
  otp: word('otp|totp|one\\s*time\\s*(code|password)|verification\\s*code|authentication\\s*code|security\\s*code'),
  pin: word('pin'),
  'recovery-code': word('(recovery|backup|rescue)\\s*code'),
  other: word('search|postal|zip|card\\s*security|cvc|cvv|coupon|promo|api\\s*key|access\\s*token'),
};

/** Compound id/name rule. The joined name (digits and separators removed) must
 * END with a known word. A word-by-word version was wrong: user_phone,
 * member_since and remember_login must stay without a role. */
const compoundUsername = /(user|usr|member|login|logon|nick|uname|usuario)(name|id)?$/u;
const compoundEmail = /(e?mail|correo)$/u;
const compoundReject = /new|confirm|repeat|retype|first|last|full|given|family|display|real|search|captcha|remember/u;
export function compoundIdentifierRole(value: string): 'username' | 'email-identifier' | null {
  const joined = normalizeText(value).replace(/[^\p{L}]+/gu, '');
  if (!joined || compoundReject.test(joined)) return null;
  if (compoundUsername.test(joined)) return 'username';
  if (compoundEmail.test(joined)) return 'email-identifier';
  return null;
}

function context(features: GroupFeatures): { login: boolean; register: boolean; reset: boolean; change: boolean; challenge: boolean; negative: boolean; mixed: boolean } {
  const entries = features.text.map(normalizeText);
  const text = entries.join(' ');
  const loginPattern = word('sign\\s*in|log\\s*in|login|authenticate|continue|enter\\s*password|confirm\\s*your\\s*password|вход|войти|авторизация|iniciar\\s*sesi[oó]n|entrar|acceder');
  const registerPattern = word('sign\\s*up|register|registration|create\\s*(an?\\s*)?account|join\\s*us|регистрация|зарегистрироваться|registrarse|crear\\s*(una\\s*)?cuenta');
  return {
    login: loginPattern.test(text),
    register: registerPattern.test(text),
    reset: word('(reset|forgot|recover)\\s*(your\\s*)?password').test(text),
    change: word('(change|update)\\s*(your\\s*)?password').test(text),
    challenge: word('verification|verify|authentication|one\\s*time|otp|security\\s*code').test(text),
    negative: word('newsletter|subscribe|contact\\s*us|checkout|payment|shipping|search').test(text),
    // One text naming both sign-in and create-account (for example the heading
    // "Sign in or create account") is a mixed heading. Login and register words
    // in separate elements (a sign-in heading plus a create-account button) are
    // not mixed: that conflict stays contradictory.
    mixed: entries.some((entry) => loginPattern.test(entry) && registerPattern.test(entry)),
  };
}

/** Context flags as fixed codes, only the true ones, in stable order. These are
 * the only group-text signals that diagnostics may report. Never the text. */
export function contextFlags(features: GroupFeatures): readonly string[] {
  const ctx = context(features);
  return (['login', 'register', 'reset', 'change', 'challenge', 'negative', 'mixed'] as const).filter((flag) => ctx[flag]);
}

/** Explainable development scores; these are not calibrated probabilities. */
export function classifyField(features: FieldFeatures, group: GroupFeatures = { text: [] }): RoleResult {
  const scores: Partial<Record<FieldRole, number>> = {};
  const codes: string[] = [];
  const add = (role: FieldRole, score: number, code: string): void => {
    scores[role] = (scores[role] ?? 0) + score;
    codes.push(code);
  };
  for (const [source, values, weight] of [['label', features.labels, 35], ['row-label', features.rowLabels ?? [], 25], ['identifier', features.identifiers, 25], ['hint', features.hints, 10]] as const) {
    // One vote per evidence source avoids amplifying duplicate labels.
    const voted = new Set<FieldRole>();
    for (const [role, pattern] of Object.entries(patterns) as [FieldRole, RegExp][]) {
      if (values.some((value) => matches(value, pattern))) { add(role, weight, `${source}-${role}`); voted.add(role); }
    }
    const local = new Map<FieldRole, string>();
    for (const value of values) for (const evidence of localizedRoleEvidence(value)) local.set(evidence.role, evidence.featureId);
    for (const [role, code] of local) {
      // Localization augments the source vote; it does not double its weight.
      if (!codes.includes(`${source}-${role}`)) { add(role, weight, code); voted.add(role); }
    }
    if (source === 'identifier') {
      // Same weight, one vote per source: skip a role that another rule already voted for.
      for (const role of new Set(values.map(compoundIdentifierRole))) {
        if (role && !voted.has(role)) add(role, weight, `identifier-compound-${role}`);
      }
    }
  }
  const detail = features.autocomplete.valid ? features.autocomplete.detail : null;
  const explicit: FieldRole | null = detail === 'username' ? 'username' : detail === 'email' ? 'email-identifier'
    : detail === 'current-password' ? 'current-password' : detail === 'new-password' ? 'new-password'
    : detail === 'one-time-code' ? 'otp' : detail && (detail.startsWith('cc-') || ['postal-code', 'street-address', 'url', 'tel'].includes(detail)) ? 'other' : null;
  if (features.inputType === 'search') add('other', 100, 'search-control');
  if (features.inputType === 'email') add('email-identifier', 25, 'email-control');
  if (features.inputType === 'password') add('current-password', 20, 'masked-control');
  if (explicit) add(explicit, 100, `autocomplete-${explicit}`);

  const ctx = context(group);
  const confirmation = (scores['confirm-new-password'] ?? 0) >= 25;
  let semanticRole: FieldRole | null = null;
  if (explicit === 'new-password' && confirmation) semanticRole = 'confirm-new-password';
  else if (explicit) semanticRole = explicit;
  else if ((scores.other ?? 0) >= 25) semanticRole = 'other';
  else if ((scores['recovery-code'] ?? 0) >= 25) semanticRole = 'recovery-code';
  else if ((scores.pin ?? 0) >= 25) semanticRole = 'pin';
  else if ((scores.otp ?? 0) >= 25) semanticRole = 'otp';
  else if (confirmation) semanticRole = 'confirm-new-password';
  else if ((scores['new-password'] ?? 0) >= 25) semanticRole = 'new-password';
  else if ((scores['current-password'] ?? 0) >= 20) {
    semanticRole = (ctx.register || ctx.reset) && !ctx.login ? 'new-password' : 'current-password';
    if (semanticRole === 'new-password') add('new-password', 35, 'new-secret-context');
  } else {
    const candidates = (['username', 'email-identifier'] as const).map((role) => ({ role, score: scores[role] ?? 0 })).sort((a, b) => b.score - a.score);
    const [top, next] = [candidates[0]!, candidates[1]!];
    if (top.score >= 25 && top.score - next.score >= 10) semanticRole = top.role;
    else if (top.score >= 25 && next.score >= 25) {
      // Username and email tie: both fill from the vault username, so the role
      // choice cannot write a wrong secret. Abstain if any other role is close.
      const rival = (['current-password', 'new-password', 'confirm-new-password', 'otp', 'pin', 'recovery-code', 'other'] as const)
        .some((role) => (scores[role] ?? 0) >= top.score - 10);
      if (!rival) { semanticRole = 'username'; codes.push('identifier-tie'); }
    }
  }
  if (semanticRole === 'otp' && features.maxLength === 1) {
    semanticRole = 'otp-slot';
    add('otp-slot', scores.otp ?? 35, 'segmented-otp');
  }
  if (explicit && ['current-password', 'new-password'].includes(explicit)
      && ((scores.otp ?? 0) >= 25 || (scores.pin ?? 0) >= 25 || (scores.other ?? 0) >= 25 || (scores['recovery-code'] ?? 0) >= 25)) {
    semanticRole = null;
    codes.push('contradictory-semantics');
  }
  if (explicit === 'current-password' && ((scores['new-password'] ?? 0) >= 25 || confirmation)) {
    semanticRole = null;
    codes.push('contradictory-semantics');
  }
  if (features.inputType === 'search' && explicit && explicit !== 'other') {
    semanticRole = null;
    codes.push('contradictory-semantics');
  }
  if (semanticRole) scores[semanticRole] = Math.max(scores[semanticRole] ?? 0, 35);
  return { roleScores: scores, semanticRole, featureIds: [...new Set(codes)] };
}

export function classifyGroup(fields: readonly FieldObservation[], features: GroupFeatures): GroupAssessment {
  const first = fields[0];
  if (!first) throw new Error('empty-group');
  const active = fields.filter((field) => field.visibleAtCollection && field.editable);
  const role = (name: FieldRole): number => active.filter((field) => field.semanticRole === name).length;
  const identifiers = role('username') + role('email-identifier');
  const current = role('current-password');
  const fresh = role('new-password');
  const confirmation = role('confirm-new-password');
  const otp = role('otp') + role('otp-slot');
  const ctx = context(features);
  // A rule (Jev or a saved mapping) that assigns an identifier to a visible,
  // editable field is explicit evidence of a sign-in step. It overrides a
  // non-authentication result from context words alone. Hard blocks do not
  // move: `active` already holds only visible, editable fields, a search
  // control never counts here, and contradictory roles stay blockers below.
  const targetedIdentifier = active.some((field) => field.featureIds.includes('rule:targeted')
    && (field.semanticRole === 'username' || field.semanticRole === 'email-identifier')
    && field.inputType !== 'search' && !field.featureIds.includes('search-control')
    && !field.featureIds.includes('contradictory-semantics'));
  const blockers: string[] = [];
  const hypotheses: { flow: AuthFlow; score: number }[] = [];
  const candidate = (flow: AuthFlow, score: number): void => { hypotheses.push({ flow, score }); };
  if (active.some((field) => field.featureIds.includes('contradictory-semantics'))) blockers.push('ambiguous-role');
  if (fields.every((field) => field.elementKind === 'custom') && fields.some((field) => field.visibleAtCollection)) blockers.push('unsupported-control');
  if (current > 1 || fresh > 1 || confirmation > 1 || identifiers > 1) blockers.push('ambiguous-assignment');
  if (current && fresh) candidate('password-change', 120);
  else if (fresh || confirmation) {
    if (current === 0 && ctx.reset) candidate('password-reset', 110);
    else if (ctx.register) candidate('registration', 110);
    else if (ctx.change) candidate('password-change', 95);
    else candidate('password-reset', 65);
    if (confirmation && !fresh) blockers.push('unpaired-confirmation');
  } else if (current) {
    candidate(identifiers ? 'login' : 'reauthentication', 100);
    // A mixed heading, or a rule-assigned identifier, shows a sign-in step with
    // a current password: the register word in it is not a contradiction. A
    // reset word, or register and login words from separate elements, stays so.
    if ((ctx.register || ctx.reset) && !(!ctx.reset && ctx.register && (ctx.mixed || targetedIdentifier))) blockers.push('contradictory-flow');
  } else if (otp) candidate('otp-challenge', 100);
  else if (role('recovery-code')) candidate('recovery-challenge', 100);
  // No visible new or confirm password reaches this branch (they are handled
  // above), so one identifier with a mixed heading is an email-first sign-in
  // step, and a rule-assigned identifier needs no login word at all.
  else if (identifiers && !ctx.negative && (targetedIdentifier || (ctx.login && (!ctx.register || ctx.mixed)))) candidate('identifier-first', targetedIdentifier ? 95 : 90);
  else if (identifiers && active.some((field) => field.autocomplete.detail === 'username') && !ctx.negative && !ctx.register) candidate('identifier-first', 65);
  else candidate('non-authentication', 80);
  if (ctx.negative && (current || fresh || otp)) { candidate('non-authentication', 90); blockers.push('contradictory-flow'); }
  if (current && fresh && ctx.register) { candidate('registration', 110); blockers.push('contradictory-flow'); }
  if (fresh && !current && ctx.login) { candidate('login', 90); blockers.push('contradictory-flow'); }
  let selectedFlow = blockers.length ? 'ambiguous' as const : hypotheses[0]!.flow;
  if (ctx.register && ctx.reset && (fresh || confirmation)) {
    if (!hypotheses.some((hypothesis) => hypothesis.flow === 'registration')) candidate('registration', 110);
    if (!hypotheses.some((hypothesis) => hypothesis.flow === 'password-reset')) candidate('password-reset', 110);
    blockers.push('ambiguous-flow'); selectedFlow = 'ambiguous';
  }
  const need: CredentialNeed = selectedFlow === 'ambiguous' ? 'unknown'
    : current ? 'current-secret-requested' : fresh || confirmation ? 'new-secret-requested'
    : otp || role('recovery-code') ? 'one-time-secret-requested' : selectedFlow === 'identifier-first' ? 'identifier-only'
    : 'no-secret-control-observed';
  return { groupHandle: first.groupHandle, revision: first.revision, fields, hypotheses, selectedFlow, need, blockers: [...new Set(blockers)], ruleState: 'heuristic', contextFlags: contextFlags(features) };
}

export type AssignmentResult = { readonly assignments: readonly FillAssignment[]; readonly reason: string | null };

/** Bounded maximum-score assignment inside one selected group. A tied choice
 * abstains; no document-global maxima or arbitrary first candidate are used. */
export function assignFields(group: GroupAssessment, operation: FillOperation, selectedHandle?: string): AssignmentResult {
  const fail = (reason: string): AssignmentResult => ({ assignments: [], reason });
  if (group.ruleState === 'blocked') return fail('site-rule-blocked');
  if (group.ruleState === 'unavailable') return fail('site-rule-unavailable');
  if (selectedHandle && group.selectedFlow === 'ambiguous' && group.blockers.length
      && group.blockers.every((reason) => reason === 'ambiguous-assignment')
      && (operation === 'login' || operation === 'identifier')) {
    const selected = group.fields.find((field) => field.handle === selectedHandle && ['username', 'email-identifier'].includes(field.semanticRole ?? ''));
    const nonIdentifierRoles = ['current-password', 'new-password', 'confirm-new-password'];
    if (selected && nonIdentifierRoles.every((role) => group.fields.filter((field) => field.editable && field.visibleAtCollection && field.semanticRole === role).length <= 1)) {
      const fields = group.fields.filter((field) => field === selected || !['username', 'email-identifier'].includes(field.semanticRole ?? ''));
      const hypothesis = group.hypotheses[0]?.flow;
      if (hypothesis && hypothesis !== 'ambiguous') return assignFields({ ...group, fields, selectedFlow: hypothesis, blockers: [] }, operation, selectedHandle);
    }
  }
  if (group.selectedFlow === 'ambiguous' || group.selectedFlow === 'non-authentication') return fail('ambiguous-group');
  const allowed: Readonly<Partial<Record<FillOperation, readonly AuthFlow[]>>> = {
    login: ['login', 'reauthentication'], identifier: ['identifier-first', 'login'],
    'generate-new-password': ['registration', 'password-reset'], 'change-password': ['password-change'],
    otp: ['otp-challenge', 'login'],
  };
  if (operation === 'manual-single-field') return fail('manual-role-selection-required');
  if (!allowed[operation]?.includes(group.selectedFlow)) return fail('operation-flow-mismatch');
  const eligible = group.fields.filter((field) => field.elementKind === 'input' && field.editable && field.visibleAtCollection && field.semanticRole);
  const selectedIdentifier = eligible.find((field) => field.handle === selectedHandle && ['username', 'email-identifier'].includes(field.semanticRole ?? ''));
  const slots: { roles: readonly FieldRole[]; source: FillAssignment['source']; optional?: boolean }[] = [];
  if (operation === 'login' || operation === 'identifier') {
    slots.push({ roles: ['username', 'email-identifier'], source: 'username', optional: operation === 'login' && group.selectedFlow === 'reauthentication' });
  }
  if (operation === 'login' || operation === 'change-password') slots.push({ roles: ['current-password'], source: 'saved-password' });
  if (operation === 'generate-new-password' || operation === 'change-password') {
    slots.push({ roles: ['new-password'], source: 'generated-password' });
    slots.push({ roles: ['confirm-new-password'], source: 'generated-password', optional: true });
  }
  if (operation === 'otp') {
    const otpSlots = eligible.filter((field) => field.semanticRole === 'otp-slot');
    if (otpSlots.length) {
      if (![4, 6, 8].includes(otpSlots.length)) return fail('unsupported-otp-topology');
      if (eligible.some((field) => field.semanticRole === 'otp')) return fail('ambiguous-assignment');
      return { assignments: otpSlots.map((field) => ({ handle: field.handle, role: 'otp-slot', source: 'otp' })), reason: null };
    }
    slots.push({ roles: ['otp'], source: 'otp' });
  }
  let states: { assignments: FillAssignment[]; score: number }[] = [{ assignments: [], score: 0 }];
  for (const slot of slots) {
    let candidates = eligible.filter((field) => slot.roles.includes(field.semanticRole!));
    if (selectedIdentifier && slot.source === 'username') candidates = candidates.filter((field) => field.handle === selectedIdentifier.handle);
    if (!candidates.length) { if (slot.optional) continue; return fail('missing-required-role'); }
    if (candidates.length > 12) return fail('candidate-budget-exceeded');
    states = states.flatMap((state) => candidates.filter((field) => !state.assignments.some((assignment) => assignment.handle === field.handle))
      .map((field) => ({ score: state.score + (field.roleScores[field.semanticRole!] ?? 0), assignments: [...state.assignments, { handle: field.handle, role: field.semanticRole!, source: slot.source }] })));
    if (states.length > 256) return fail('assignment-budget-exceeded');
  }
  states.sort((a, b) => b.score - a.score);
  if (!states[0]?.assignments.length) return fail('missing-required-role');
  if (states[1] && states[0].score - states[1].score < 15) return fail('ambiguous-assignment');
  return { assignments: states[0].assignments, reason: null };
}

export function selectGroup(groups: readonly GroupAssessment[], selectedHandle?: string): { readonly group: GroupAssessment | null; readonly reason: string | null } {
  const candidates = selectedHandle ? groups.filter((group) => group.groupHandle === selectedHandle || group.fields.some((field) => field.handle === selectedHandle))
    : groups.filter((group) => group.selectedFlow !== 'non-authentication');
  return candidates.length === 1 ? { group: candidates[0]!, reason: null } : { group: null, reason: candidates.length ? 'ambiguous-group' : 'no-authentication-group' };
}
