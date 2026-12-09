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
  readonly minLength?: number | null;
  readonly inputMode: string;
  /** HTML `pattern` attribute text, used only as a shape hint. */
  readonly pattern?: string | null;
  /** Tokens of the `data-form-type` attribute (a non-standard autofill hint). */
  readonly formTypes?: readonly string[];
}
export interface GroupFeatures {
  readonly text: readonly string[];
  /** The group holds a submit control (a submit button, a submit input or a role=button). */
  readonly hasSubmit?: boolean;
  /** Accessible names of the group's submit controls only. Auto-fill uses these
   * to reject a subscribe/sign-up/register form without reading the whole text. */
  readonly submitText?: readonly string[];
  /** The broker found saved logins that match the frame URL. A fact from native-count/native-match, never read here. */
  readonly savedLoginMatches?: boolean;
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
  otp: word('otp|totp|tfa|mfa|2\\s*fa|two\\s*factor|two\\s*step|2\\s*step|authenticator(\\s*code)?|one\\s*time|verification\\s*code|authentication\\s*code'),
  pin: word('pin'),
  'recovery-code': word('(recovery|backup|rescue)\\s*code'),
  other: word('search|postal|zip|card\\s*security|cvc|cvv|coupon|promo|api\\s*key|access\\s*token'),
};

/** Words that force the neutral role even when a length or shape hint looks OTP-like. */
const otherVeto = word('phone|mobile|telephone|tel|captcha');
/** Authenticator or 2FA wording. It marks a real one-time code, so it cancels the
 * phone veto and lets a masked field keep the OTP role. */
const authenticatorWord = word('authenticator|auth\\s*app|app\\s*code|2\\s*fa|tfa|mfa|two\\s*factor|two\\s*step|2\\s*step');
/** Text that marks payment/card context. A security code there is a card CVC. */
const paymentContext = word('payment|checkout|billing|credit\\s*card|debit\\s*card|card\\s*number|card|cvc|cvv|purchase');
const securityCodeWord = word('security\\s*code');
/** Codes that must never be treated as an OTP. */
const neverOtp = word('zip|postal|post\\s*code|postcode|promo|coupon|card\\s*security|cvc|cvv');

/** Compound id/name rule. The joined name (digits and separators removed) must
 * END with a known word. A word-by-word version was wrong: user_phone,
 * member_since and remember_login must stay without a role. */
const compoundUsername = /(user|usr|member|login|logon|nick|uname|usuario)(name|id)?$/u;
const compoundEmail = /(e?mail|correo)$/u;
const compoundReject = /new|confirm|repeat|retype|first|last|full|given|family|display|real|search|captcha|remember|invite|assign|recipient|filter|mention|touser/u;
export function compoundIdentifierRole(value: string): 'username' | 'email-identifier' | null {
  const joined = normalizeText(value).replace(/[^\p{L}]+/gu, '');
  if (!joined || compoundReject.test(joined)) return null;
  if (compoundUsername.test(joined)) return 'username';
  if (compoundEmail.test(joined)) return 'email-identifier';
  return null;
}

/** A compound id or name that words a sign-in identifier. Accept only a
 * `login`/`logon`/`signin` token combined with `name`/`id`, or exactly
 * `username`, `userid`, `loginid` or `userloginid` (`user_name` and `user_id`
 * collapse to these). A bare `user` suffix such as `inviteUser` does not count.
 * It is a popup candidate only; a fill also needs a login/identity word. */
const loginNameWords = new Set(['login', 'logon', 'signin']);
const loginSuffixWords = new Set(['name', 'id']);
const loginExactNames = new Set(['username', 'userid', 'loginid', 'userloginid']);
export function loginNameIdentifier(value: string): boolean {
  const tokens = normalizeText(value).split(' ').filter(Boolean);
  if (!tokens.length) return false;
  const joined = tokens.join('');
  if (compoundReject.test(joined)) return false;
  if (loginExactNames.has(joined)) return true;
  const canonical: string[] = [];
  for (let index = 0; index < tokens.length; index++) {
    if (tokens[index] === 'sign' && tokens[index + 1] === 'in') { canonical.push('signin'); index++; continue; }
    canonical.push(tokens[index]!);
  }
  if (canonical.length !== 2) return false;
  const [left, right] = canonical;
  return (loginNameWords.has(left!) && loginSuffixWords.has(right!)) || (loginSuffixWords.has(left!) && loginNameWords.has(right!));
}

/** Box words that never get an automatic identifier fill: newsletter,
 * subscribe, search, coupon, promo, contact and comment, in the supported
 * languages (English, Spanish, German, French, Russian). */
const autoFillNegativeText = word('newsletter|bolet[ií]n|рассылк\\p{L}*|subscribe|suscr\\p{L}*|abonn\\p{L}*|подпис\\p{L}*|search|buscar|busca|suche\\p{L}*|suchen|recherch\\p{L}*|поиск\\p{L}*|coupon|cup[oó]n|gutschein|купон\\p{L}*|promo(?:tion)?|promoci[oó]n|промокод\\p{L}*|contact\\p{L}*|kontakt\\p{L}*|comment\\p{L}*|kommentar\\p{L}*|coment\\p{L}*|коммент\\p{L}*');
/** Submit words that mark a non-login form, so auto-fill stays off even when the
 * group also holds a login word. */
const autoFillNegativeSubmit = word('subscribe|suscr\\p{L}*|abonn\\p{L}*|подпис\\p{L}*|sign\\s*up|register|registr\\p{L}*|inscri\\p{L}*|зарегистр\\p{L}*');

/** Compound id/name rule for OTPs: the joined value ends with a known OTP word. */
const compoundOtp = /(otp|totp|otc|mfacode|2facode|twofactor|twofactorcode|verificationcode|onetimecode|authcode|otpcode)$/u;
export function compoundOtpIdentifier(value: string): boolean {
  const joined = normalizeText(value).replace(/[^\p{L}\p{N}]+/gu, '');
  return joined !== '' && compoundOtp.test(joined);
}

/** A bare `mfa`, `tfa` or `2fa` id/name can name an account settings toggle, so
 * an identifier needs a partner word. `otp`, `totp` and `otc` still vote, also as
 * `otp-0` or `otp_0` slot names. */
const toggleOtpTokens = new Set(['mfa', 'tfa', '2fa']);
function bareOtpToggle(value: string): boolean {
  const tokens = normalizeText(value).split(' ').filter(Boolean);
  return tokens.length > 0 && tokens.every((token) => toggleOtpTokens.has(token) || /^\d+$/u.test(token));
}

/** A field whose numeric length/shape suggests a one-time code. Shape alone
 * never assigns a role; it only adds a small OTP vote. */
export function otpShape(features: FieldFeatures): boolean {
  if (features.inputType === 'email' || features.inputMode === 'email') return false;
  const typeSignal = ['numeric', 'decimal', 'tel'].includes(features.inputMode)
    || (features.pattern ?? '').includes('\\d') || (features.pattern ?? '').includes('[0-9]')
    || features.inputType === 'tel' || features.inputType === 'number';
  const lengthSignal = features.maxLength === null
    || (features.maxLength >= 4 && features.maxLength <= 10);
  return typeSignal && lengthSignal;
}

function context(features: GroupFeatures): { login: boolean; register: boolean; reset: boolean; change: boolean; challenge: boolean; negative: boolean; mixed: boolean } {
  const entries = features.text.map(normalizeText);
  const text = entries.join(' ');
  const loginPattern = word('sign\\s*in|log\\s*in|login|authenticate|continue|verif(?:y|ica)\\s*(?:your|tu)\\s*ident(?:ity|idad)|identif[ií]cate|enter\\s*password|confirm\\s*your\\s*password|вход|войти|авторизация|iniciar\\s*sesi[oó]n|entrar|accede|acceder|acceso|weiter|anmelden|continuer|connexion');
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

/** How a one-time code reaches the user. Internal group hints only; they are
 * exposed on the detector result but never added to the diagnostics flags. */
function deliveryFlags(features: GroupFeatures): { delivered: boolean; authenticator: boolean } {
  const raw = features.text.join(' ');
  const text = features.text.map(normalizeText).join(' ');
  const maskedContact = /(?:\*{2,}\s*\d{2,}|[\p{L}]\*{2,}@|\*{3,})/u.test(raw);
  const delivered = maskedContact
    || word('sms|text\\s*message|e\\s*mail(?:ed)?|resend|send\\s*again|new\\s*code').test(text);
  const authenticator = word('authenticator|auth\\s*app|app\\s*code').test(text);
  return { delivered, authenticator };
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
      // A bare OTP abbreviation used as an id/name is only a field name, not
      // proof of a one-time code: skip it so shape or a descriptive name must vote.
      const hit = role === 'otp' && source === 'identifier'
        ? values.some((value) => matches(value, pattern) && !bareOtpToggle(value))
        : values.some((value) => matches(value, pattern));
      if (hit) { add(role, weight, `${source}-${role}`); voted.add(role); }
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
        if (role && !voted.has(role)) { add(role, weight, `identifier-compound-${role}`); voted.add(role); }
      }
      // A login-style compound id or name (`userLoginId`, `loginName`) is a
      // sign-in identifier even without a login word in the page context.
      if (values.some(loginNameIdentifier)) {
        if (!voted.has('username')) add('username', weight, 'identifier-login-name');
        else codes.push('identifier-login-name');
      }
      if (!voted.has('otp') && values.some((value) => compoundOtpIdentifier(value) && !bareOtpToggle(value))) add('otp', weight, 'identifier-compound-otp');
    }
  }
  // A `data-form-type` token list that names otp is a strong, non-standard hint.
  if ((features.formTypes ?? []).some((token) => normalizeText(token) === 'otp')) add('otp', 60, 'sawf-otp');
  // Length and numeric shape vote for OTP but can never set the role alone.
  const shape = otpShape(features);
  if (shape) {
    add('otp', 15, 'otp-shape');
    if ([...features.labels, ...(features.rowLabels ?? []), ...features.identifiers, ...features.hints]
      .some((value) => matches(value, word('code|token')))) add('otp', 10, 'otp-weak');
  }
  const fieldText = [...features.labels, ...(features.rowLabels ?? []), ...features.identifiers, ...features.hints];
  const detail = features.autocomplete.valid ? features.autocomplete.detail : null;
  const explicit: FieldRole | null = detail === 'username' ? 'username' : detail === 'email' ? 'email-identifier'
    : detail === 'current-password' ? 'current-password' : detail === 'new-password' ? 'new-password'
    : detail === 'one-time-code' ? 'otp' : detail && (detail.startsWith('cc-') || detail.startsWith('tel') || ['postal-code', 'street-address', 'url'].includes(detail)) ? 'other' : null;
  const fieldAuthenticator = fieldText.some((value) => matches(value, authenticatorWord));
  const groupAuthenticator = group.text.some((value) => matches(value, authenticatorWord));
  // The word "phone" can name the place that shows the code ("on your phone"), so
  // it does not veto a field that already carries one-time-code or authenticator proof.
  const otpVeto = fieldText.some((value) => matches(value, otherVeto))
    && detail !== 'one-time-code' && !fieldAuthenticator;
  if (otpVeto) codes.push('otp-veto');
  // "security code" is a one-time code only outside payment/card context.
  if (fieldText.some((value) => matches(value, securityCodeWord))) {
    if (paymentContext.test(group.text.map(normalizeText).join(' '))) add('other', 35, 'payment-security-code');
    else add('otp', 35, 'security-code-otp');
  }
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
  if ((semanticRole === 'otp' || semanticRole === 'otp-slot') && (features.inputType === 'email' || features.inputMode === 'email')) {
    semanticRole = null;
    codes.push('contradictory-semantics');
  }
  if (otpVeto && (semanticRole === 'otp' || semanticRole === 'otp-slot')) semanticRole = null;
  // A masked control is a password unless another OTP mark proves it: the
  // one-time-code autocomplete, data-form-type=otp, authenticator/2FA words, or a
  // one-character slot. A bare "passcode" or "code" label is not enough.
  const maskedOtpProof = explicit === 'otp' || codes.includes('sawf-otp') || fieldAuthenticator || groupAuthenticator || features.maxLength === 1;
  if (features.inputType === 'password' && (semanticRole === 'otp' || semanticRole === 'otp-slot') && !maskedOtpProof) semanticRole = null;
  // Zip, postal, promo, coupon and card codes are never one-time codes.
  if (semanticRole === 'otp' && fieldText.some((value) => matches(value, neverOtp))) semanticRole = 'other';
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
  const ctx = context(features);
  // A visible-on-focus field (a floating label hidden until focus) is a
  // detection candidate: it counts for the flow but a fill re-checks exposure.
  const shown = (field: FieldObservation): boolean => field.visibleAtCollection || field.visibleOnFocus === true;
  // Group promotion: one numeric-shaped field on a challenge page becomes the
  // OTP field, even without a label, when no identifier or password is present.
  let workingFields: readonly FieldObservation[] = fields;
  const textLike = fields.filter((field) => shown(field) && field.editable
    && field.elementKind === 'input' && ['text', 'tel', 'number', 'password'].includes(field.inputType ?? ''));
  const identifierOrPassword = fields.some((field) => shown(field) && field.editable
    && ['username', 'email-identifier', 'current-password', 'new-password', 'confirm-new-password'].includes(field.semanticRole ?? ''));
  if (ctx.challenge && !ctx.negative && !identifierOrPassword && textLike.length === 1) {
    const target = textLike[0]!;
    if (target.featureIds.includes('otp-shape') && !target.featureIds.includes('otp-veto')
      && (target.semanticRole === null || target.semanticRole === 'otp')) {
      workingFields = fields.map((field) => field === target
        ? { ...field, semanticRole: 'otp', roleScores: { ...field.roleScores, otp: (field.roleScores.otp ?? 0) + 25 }, featureIds: [...field.featureIds, 'context-otp'] }
        : field);
    }
  }
  const active = workingFields.filter((field) => shown(field) && field.editable);
  const role = (name: FieldRole): number => active.filter((field) => field.semanticRole === name).length;
  const identifiers = role('username') + role('email-identifier');
  const current = role('current-password');
  const fresh = role('new-password');
  const confirmation = role('confirm-new-password');
  const otp = role('otp') + role('otp-slot');
  // A rule (Jev or a saved mapping) that assigns an identifier to a visible,
  // editable field is explicit evidence of a sign-in step. It overrides a
  // non-authentication result from context words alone. Hard blocks do not
  // move: `active` already holds only visible, editable fields, a search
  // control never counts here, and contradictory roles stay blockers below.
  const targetedIdentifier = active.some((field) => field.featureIds.includes('rule:targeted')
    && (field.semanticRole === 'username' || field.semanticRole === 'email-identifier')
    && field.inputType !== 'search' && !field.featureIds.includes('search-control')
    && !field.featureIds.includes('contradictory-semantics'));
  const loginNameIdentifierField = active.some((field) => field.featureIds.includes('identifier-login-name')
    && (field.semanticRole === 'username' || field.semanticRole === 'email-identifier'));
  // A lone identifier step: exactly one visible, editable text/email/tel field,
  // a submit control, no negative context, and no secret or code field. It is a
  // sign-in step when the field carries identifier evidence, or when the broker
  // says that saved logins match this page.
  const textLikeIdentifier = active.filter((field) => field.elementKind === 'input' && ['text', 'email', 'tel'].includes(field.inputType ?? ''));
  const loneField = textLikeIdentifier.length === 1 ? textLikeIdentifier[0]! : null;
  const groupText = features.text.map(normalizeText).join(' ');
  const loneNegative = word('search|newsletter|subscribe|coupon|promo|captcha|otp|one\\s*time|verification\\s*code|register|sign\\s*up|create\\s*(an?\\s*)?account').test(groupText);
  const loneEvidence = loneField !== null && (loneField.semanticRole === 'username' || loneField.semanticRole === 'email-identifier');
  const loneIdentifier = loneField !== null && features.hasSubmit === true && !ctx.negative && !ctx.register && !ctx.reset && !ctx.change && !loneNegative
    && current === 0 && fresh === 0 && confirmation === 0 && otp === 0 && (loneEvidence || features.savedLoginMatches === true);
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
  else if (identifiers && !ctx.negative && !ctx.register && loginNameIdentifierField) candidate('identifier-first', 85);
  else if (loneIdentifier) candidate('identifier-first', loneEvidence ? 70 : 60);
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
  // Auto-fill is stricter than the popup offer. The lone-identifier rule (saved
  // matches only) may list the item in the popup, but an automatic fill needs
  // real login evidence: a login/identity word, the identifier-login-name
  // feature, autocomplete username/email/webauthn, or a password field in the
  // form. A negative box word, or a subscribe/sign-up/register submit, keeps
  // auto-fill off.
  const autoFillAutocomplete = active.some((field) => (field.semanticRole === 'username' || field.semanticRole === 'email-identifier')
    && field.inputType !== 'search' && !field.featureIds.includes('search-control')
    && ((field.autocomplete.valid && (field.autocomplete.detail === 'username' || field.autocomplete.detail === 'email')) || field.autocomplete.webauthn));
  const autoFillPassword = fields.some((field) => field.semanticRole === 'current-password');
  // The login-name feature alone is not auto-fill evidence: a real login step
  // also needs a login/identity word, an autocomplete token or a password.
  const autoFillEvidence = ctx.login || autoFillAutocomplete || autoFillPassword;
  const autoFillNegative = autoFillNegativeText.test(groupText)
    || (features.submitText ?? []).some((value) => autoFillNegativeSubmit.test(normalizeText(value)));
  const autoFill = selectedFlow === 'identifier-first' && identifiers > 0 && current === 0 && fresh === 0 && confirmation === 0
    && otp === 0 && autoFillEvidence && !autoFillNegative && !ctx.register && !ctx.reset && !ctx.change;
  const need: CredentialNeed = selectedFlow === 'ambiguous' ? 'unknown'
    : current ? 'current-secret-requested' : fresh || confirmation ? 'new-secret-requested'
    : otp || role('recovery-code') ? 'one-time-secret-requested' : selectedFlow === 'identifier-first' ? 'identifier-only'
    : 'no-secret-control-observed';
  const delivery = deliveryFlags(features);
  return { groupHandle: first.groupHandle, revision: first.revision, fields: workingFields, hypotheses, selectedFlow, need, blockers: [...new Set(blockers)], ruleState: 'heuristic', contextFlags: contextFlags(features), delivered: delivery.delivered, authenticator: delivery.authenticator, autoFill };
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
    if (selected && nonIdentifierRoles.every((role) => group.fields.filter((field) => field.editable && (field.visibleAtCollection || field.visibleOnFocus === true) && field.semanticRole === role).length <= 1)) {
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
  const eligible = group.fields.filter((field) => field.elementKind === 'input' && field.editable && (field.visibleAtCollection || field.visibleOnFocus === true) && field.semanticRole);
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
      if (otpSlots.length < 4 || otpSlots.length > 10) return fail('unsupported-otp-topology');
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
