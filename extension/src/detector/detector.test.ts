import assert from 'node:assert/strict';
import test from 'node:test';
import type { FieldObservation, FieldRole } from '../contracts/index.js';
import { assignFields, classifyField, classifyGroup, compoundIdentifierRole, compoundOtpIdentifier, loginNameIdentifier, normalizeText, parseAutocomplete, pickAccessibleSubmitName, selectGroup, selectSlotRun, type RoleResult } from './index.js';

test('autocomplete respects ordering, contact grammar and WebAuthn position', () => {
  assert.deepEqual(parseAutocomplete('section-login username webauthn'), { valid: true, section: 'section-login', detail: 'username', webauthn: true });
  assert.equal(parseAutocomplete('section-delivery shipping home email').valid, true);
  for (const value of ['webauthn username', 'current-password section-login', 'home current-password', 'current-password new-password', 'imaginary current-password', 'section- username']) {
    assert.equal(parseAutocomplete(value).valid, false, value);
    assert.equal(parseAutocomplete(value).detail, null, value);
  }
  assert.equal(parseAutocomplete('off').valid, true);
  assert.equal(parseAutocomplete('off').detail, null);
});

test('normalization preserves Unicode and separates camelCase without CSS evidence', () => {
  assert.equal(normalizeText('  AccountUser_Name  '), 'account user name');
  assert.equal(normalizeText('ＣＯＮＴＲＡＳＥÑＡ'), 'contraseña');
});

const features = (label: string, autocomplete: string | null = null, inputType = 'text') => ({
  autocomplete: parseAutocomplete(autocomplete), inputType, labels: [label], identifiers: [], hints: [], maxLength: null, inputMode: '',
});

test('masked OTP, PIN, recovery and payment controls are distinct secret roles', () => {
  const expected: [string, FieldRole][] = [['Account PIN', 'pin'], ['Recovery code', 'recovery-code'], ['Card security code', 'other'], ['New password', 'new-password'], ['Confirm new password', 'confirm-new-password']];
  for (const [label, role] of expected) assert.equal(classifyField(features(label, null, 'password')).semanticRole, role, label);
  // A masked field needs an OTP mark beyond a label, so a bare "One-time code"
  // label alone abstains instead of taking the saved password.
  assert.equal(classifyField(features('One-time code', null, 'password')).semanticRole, null);
  assert.equal(classifyField(features('One-time code', 'one-time-code', 'password')).semanticRole, 'otp');
  assert.equal(classifyField(features('OTP', 'current-password', 'password')).semanticRole, null);
  assert.equal(classifyField(features('Search', 'username', 'search')).semanticRole, null);
});

test('a passcode word is never a one-time code; banks call the password a passcode', () => {
  const role = classifyField(features('Passcode', null, 'password'));
  assert.equal(role.semanticRole, 'current-password');
  const explicit = classifyField(features('Passcode', 'current-password', 'password'));
  assert.equal(explicit.semanticRole, 'current-password');
  // A sign-in form with a username keeps the login flow when the secret is a passcode.
  const group = classifyGroup([field('user', 'username'), observationFrom('pass', classifyField(features('Passcode', null, 'password')), { inputType: 'password' })], { text: ['Sign in'] });
  assert.equal(group.selectedFlow, 'login');
});

test('the phone veto yields to one-time-code and authenticator wording', () => {
  const autocomplete = classifyField(features('Enter the code on your phone', 'one-time-code'));
  assert.equal(autocomplete.semanticRole, 'otp');
  const label = classifyField(features('Enter the code from the authenticator app on your phone'));
  assert.equal(label.semanticRole, 'otp');
  assert(!label.featureIds.includes('otp-veto'));
});

test('autocomplete off permits local evidence, malformed semantics do not create authority', () => {
  assert.equal(classifyField(features('Password', 'off', 'password')).semanticRole, 'current-password');
  const unknown = classifyField(features('', 'unknown new-password'));
  assert.equal(unknown.semanticRole, null);
  assert.equal(unknown.featureIds.some((code) => code.startsWith('autocomplete-')), false);
});

test('new-password confirmation needs confirmation evidence', () => {
  assert.equal(classifyField(features('', 'new-password', 'password')).semanticRole, 'new-password');
  assert.equal(classifyField(features('Confirm password', 'new-password', 'password')).semanticRole, 'confirm-new-password');
  assert.equal(classifyField(features('New password', 'current-password', 'password')).semanticRole, null);
});

test('conflicting login and reset context cannot select a generated password', () => {
  const role = classifyField(features('Password', null, 'password'), { text: ['Sign in', 'Reset password'] });
  assert.equal(role.semanticRole, 'current-password');
  const assessment = classifyGroup([field('p', 'current-password')], { text: ['Sign in', 'Reset password'] });
  assert.equal(assessment.selectedFlow, 'ambiguous');
  assert.equal(assignFields(assessment, 'generate-new-password').assignments.length, 0);
});

test('localized labels use reviewable evidence without remote inference', () => {
  assert.equal(classifyField(features('Nombre de usuario')).semanticRole, 'username');
  assert.equal(classifyField(features('Contraseña')).semanticRole, 'current-password');
  assert.equal(classifyField(features('Новый пароль')).semanticRole, 'new-password');
  assert.equal(classifyField(features('Nombre de producto', null, 'search')).semanticRole, 'other');
});

function field(handle: string, role: FieldRole, overrides: Partial<FieldObservation> = {}): FieldObservation {
  return { handle, rootHandle: 'root', nativeFormHandle: 'form', groupHandle: 'group', revision: 1,
    elementKind: 'input', inputType: role.includes('password') ? 'password' : 'text',
    autocomplete: parseAutocomplete(role), featureIds: [], roleScores: { [role]: 100 }, semanticRole: role,
    editable: true, visibleAtCollection: true, emptyAtCollection: true, requiredByMarkup: false, ...overrides };
}

test('registration and reset use generated secret roles; changes keep two sources', () => {
  const fresh = field('new', 'new-password');
  const confirm = field('confirm', 'confirm-new-password');
  const signup = classifyGroup([field('user', 'username'), fresh], { text: ['Create account'] });
  assert.equal(signup.selectedFlow, 'registration');
  assert.equal(assignFields(signup, 'login').reason, 'operation-flow-mismatch');
  assert.equal(assignFields(signup, 'generate-new-password').assignments[0]?.source, 'generated-password');
  const reset = classifyGroup([fresh, confirm], { text: ['Reset password'] });
  assert.equal(reset.selectedFlow, 'password-reset');
  assert.deepEqual(assignFields(reset, 'generate-new-password').assignments.map((entry) => entry.source), ['generated-password', 'generated-password']);
  const change = classifyGroup([field('old', 'current-password'), fresh, confirm], { text: ['Change password'] });
  assert.equal(change.selectedFlow, 'password-change');
  assert.deepEqual(assignFields(change, 'change-password').assignments.map((entry) => entry.source), ['saved-password', 'generated-password', 'generated-password']);
});

test('unrelated contact and required payment fields do not request an account secret', () => {
  const contact = classifyGroup([field('email', 'email-identifier', { requiredByMarkup: true })], { text: ['Contact us'] });
  assert.equal(contact.selectedFlow, 'non-authentication');
  const payment = classifyGroup([field('cvc', 'other', { inputType: 'password', requiredByMarkup: true })], { text: ['Payment'] });
  assert.equal(payment.need, 'no-secret-control-observed');
});

test('ambiguous usernames and password counts abstain instead of arbitrary maxima', () => {
  const ambiguous = classifyGroup([field('u1', 'username'), field('u2', 'username'), field('pass', 'current-password')], { text: ['Sign in'] });
  assert.equal(ambiguous.selectedFlow, 'ambiguous');
  assert.equal(assignFields(ambiguous, 'login').assignments.length, 0);
  assert.deepEqual(assignFields(ambiguous, 'login', 'u2').assignments.map((entry) => entry.handle), ['u2', 'pass']);
  const many = classifyGroup([0, 1, 2, 3].map((n) => field(`p${n}`, 'current-password')), { text: ['Sign in'] });
  assert.equal(many.selectedFlow, 'ambiguous');
  assert.equal(assignFields(many, 'login', 'p0').assignments.length, 0);
});

test('selection stays in one group and a login never assigns an adjacent OTP', () => {
  const login = classifyGroup([field('u', 'username'), field('p', 'current-password'), field('otp', 'otp')], { text: ['Sign in'] });
  const other = { ...login, groupHandle: 'second', fields: login.fields.map((value) => ({ ...value, handle: `other-${value.handle}`, groupHandle: 'second' })) };
  assert.equal(selectGroup([login, other]).reason, 'ambiguous-group');
  assert.equal(selectGroup([login, other], 'other-p').group?.groupHandle, 'second');
  assert.deepEqual(assignFields(login, 'login').assignments.map((entry) => entry.handle), ['u', 'p']);
  assert.deepEqual(assignFields(login, 'login', 'p').assignments.map((entry) => entry.handle), ['u', 'p']);
  assert.deepEqual(assignFields(login, 'login', 'otp').assignments.map((entry) => entry.handle), ['u', 'p']);
});

test('hidden duplicate controls cannot create additional assignments', () => {
  const login = classifyGroup([field('u', 'username'), field('p', 'current-password'), field('clone', 'current-password', { visibleAtCollection: false })], { text: ['Sign in'] });
  assert.equal(login.selectedFlow, 'login');
  assert.deepEqual(assignFields(login, 'login').assignments.map((entry) => entry.handle), ['u', 'p']);
  assert.equal(assignFields({ ...login, ruleState: 'unavailable' }, 'login').reason, 'site-rule-unavailable');
  assert.equal(assignFields({ ...login, ruleState: 'blocked' }, 'login').reason, 'site-rule-blocked');
});

test('OTP slots preserve document order and unsupported counts abstain', () => {
  const slots = classifyGroup(Array.from({ length: 6 }, (_, index) => field(`slot${index}`, 'otp-slot')), { text: ['Verification'] });
  assert.equal(slots.selectedFlow, 'otp-challenge');
  assert.deepEqual(assignFields(slots, 'otp').assignments.map((entry) => entry.handle), ['slot0', 'slot1', 'slot2', 'slot3', 'slot4', 'slot5']);
  assert.equal(assignFields({ ...slots, fields: slots.fields.slice(0, 3) }, 'otp').reason, 'unsupported-otp-topology');
});

const named = (name: string, inputType = 'text') => ({
  autocomplete: parseAutocomplete(null), inputType, labels: [], identifiers: ['', name], hints: [], maxLength: null, inputMode: '',
});
const rowLabeled = (text: string, inputType = 'text') => ({ ...named('', inputType), rowLabels: [text] });

test('compound id and name ending with a login word becomes username or email', () => {
  for (const name of ['inmembername', 'loginname', 'usrname', 'UserLogin', 'nombreusuario', 'nick', 'user_name9', 'logon']) {
    assert.equal(classifyField(named(name)).semanticRole, 'username', name);
    assert.equal(classifyField(named(name)).roleScores.username, 35, name);
  }
  for (const name of ['usermail', 'correo', 'e-mail', 'EMAIL']) assert.equal(classifyField(named(name)).semanticRole, 'email-identifier', name);
  assert(classifyField(named('inmembername')).featureIds.includes('identifier-compound-username'));
});

test('compound names that only contain a login word stay without a role', () => {
  for (const name of ['user_phone', 'user_address', 'member_since', 'billing_account', 'remember_login', 'searchuser', 'firstname', 'newusername', 'confirm_login',
    'lastlogin', 'fullname', 'display_name', 'realname', 'captcha_login', 'given_name', 'family_name', 'x17', '']) {
    assert.equal(compoundIdentifierRole(name), null, name);
    assert.equal(classifyField(named(name)).semanticRole, null, name);
  }
});

test('the login-name feature accepts only explicit login identifier names', () => {
  for (const name of ['username', 'user_name', 'userid', 'user_id', 'loginid', 'login_id', 'userloginid', 'user_login_id',
    'login_name', 'signin_id', 'signin_name', 'logon_id', 'name_login', 'id_login']) {
    assert.equal(loginNameIdentifier(name), true, name);
  }
  for (const name of ['inviteUser', 'assignUser', 'recipientUser', 'filterByUser', 'mentionUser', 'touser', 'user', 'usr', 'nombreusuario', 'searchuser']) {
    assert.equal(loginNameIdentifier(name), false, name);
  }
});

test('a user-management name is not a login identifier and never auto-fills', () => {
  const invite = classifyField(named('inviteUser'));
  assert.equal(invite.semanticRole, null);
  assert(!invite.featureIds.includes('identifier-login-name'));
  const observation: FieldObservation = { ...field('u', 'username'), semanticRole: null, autocomplete: parseAutocomplete(null), featureIds: [] };
  const group = classifyGroup([observation], { text: ['Add people to this team'], hasSubmit: true });
  assert.notEqual(group.selectedFlow, 'identifier-first');
  assert.equal(group.autoFill, false);
});

test('the reject list stops the compound rule only', () => {
  assert.equal(compoundIdentifierRole('repeat_email'), null);
  assert(!classifyField(named('repeat_email')).featureIds.includes('identifier-compound-email-identifier'));
});

test('compound evidence has one identifier vote and cannot override a password', () => {
  const both = classifyField({ ...named('username'), identifiers: ['username', 'loginname'] });
  assert.equal(both.roleScores.username, 35);
  assert.equal(classifyField(named('userlogin', 'password')).semanticRole, 'current-password');
});

test('previous table cell label is a separate row-label source', () => {
  const role = classifyField(rowLabeled('Электронная почта'));
  assert.equal(role.semanticRole, 'email-identifier');
  assert(role.featureIds.includes('localized:ru.email-full'));
  assert.equal(classifyField(rowLabeled('Введите Ваш пароль', 'password')).semanticRole, 'current-password');
  assert.equal(classifyField(rowLabeled('Введите Ваше имя')).semanticRole, null);
});

test('Cyrillic and Spanish form words are detected in group context', () => {
  const password = field('p', 'current-password');
  for (const word of ['Вход', 'Войти', 'Авторизация', 'Iniciar sesión', 'Entrar', 'Acceder']) {
    const login = classifyGroup([field('u', 'username'), password], { text: [word] });
    assert.equal(login.selectedFlow, 'login', word);
    assert.deepEqual(login.blockers, [], word);
  }
  for (const word of ['Регистрация', 'Зарегистрироваться', 'Registrarse', 'Crear cuenta']) {
    const signup = classifyGroup([field('u', 'username'), field('n', 'new-password')], { text: [word] });
    assert.equal(signup.selectedFlow, 'registration', word);
  }
  // Near misses: the word must stand alone.
  for (const word of ['Входной', 'Подвход', 'Регистрационный', 'Entrarse']) {
    assert.equal(classifyGroup([field('p', 'current-password')], { text: [word] }).selectedFlow, 'reauthentication', word);
  }
  // A Cyrillic registration word turns an unlabeled password into a new password.
  const labelled = (text: string) => classifyField({ ...features('Пароль', null, 'password') }, { text: [text] }).semanticRole;
  assert.equal(labelled('Регистрация'), 'new-password');
  assert.equal(labelled('Вход'), 'current-password');
});

test('new Russian and Spanish vocabulary maps to the identifier roles', () => {
  const expected: [string, FieldRole][] = [['Логин', 'username'], ['Пользователь', 'username'], ['Ник', 'username'], ['Никнейм', 'username'],
    ['Почта', 'email-identifier'], ['Эл. почта', 'email-identifier'], ['Электронная почта', 'email-identifier'], ['Correo', 'email-identifier'],
    ['Correo electrónico', 'email-identifier'], ['Повторите пароль', 'confirm-new-password'], ['Contrasena', 'current-password']];
  for (const [label, role] of expected) assert.equal(classifyField(features(label)).semanticRole, role, label);
  // Bare first-name words are not usernames.
  for (const label of ['Имя', 'Ваше имя', 'Введите Ваше имя']) assert.equal(classifyField(features(label)).semanticRole, null, label);
});

const tieFeatures = (overrides: { inputType?: string; labels?: readonly string[]; identifiers?: readonly string[]; hints?: readonly string[] } = {}) =>
  ({ ...features(''), labels: [], identifiers: ['login', 'email'], ...overrides });

test('username and email tie gives the username identifier role', () => {
  const tie = classifyField(tieFeatures());
  assert.equal(tie.semanticRole, 'username');
  assert.ok(tie.featureIds.includes('identifier-tie'));
  // The tie role fills from the vault username, like any identifier.
  const assessment = classifyGroup([field('u', 'username'), field('p', 'current-password')], { text: [] });
  assert.deepEqual(assignFields(assessment, 'login').assignments.map((entry) => entry.source), ['username', 'saved-password']);
  // A clear winner keeps its role; a weak hint-only score is not enough.
  assert.equal(classifyField(tieFeatures({ labels: ['E-mail'] })).semanticRole, 'email-identifier');
  assert.equal(classifyField(tieFeatures({ identifiers: [], hints: ['username', 'email'] })).semanticRole, null);
});

test('username and email tie abstains when another role is close', () => {
  for (const [name, overrides] of [
    ['search control', { inputType: 'search' }], ['masked control', { inputType: 'password' }],
    ['one-time label', { labels: ['One-time code'] }], ['new password label', { labels: ['New password'] }],
  ] as const) {
    const role = classifyField(tieFeatures(overrides)).semanticRole;
    assert.ok(role !== 'username' && role !== 'email-identifier', name);
  }
});

test('localized Russian accusative email phrases give email evidence', () => {
  assert.equal(classifyField(features('Введите электронную почту')).semanticRole, 'email-identifier');
  assert.equal(classifyField(features('Введите почту')).semanticRole, 'email-identifier');
  assert.equal(classifyField(features('Электронную подпись')).semanticRole, null);
});

test('login words in group context select identifier-first', () => {
  // The collector adds visible [role=button] text to this context list.
  assert.equal(classifyGroup([field('e', 'email-identifier')], { text: ['ENTRAR'] }).selectedFlow, 'identifier-first');
  assert.equal(classifyGroup([field('e', 'email-identifier')], { text: [] }).selectedFlow, 'non-authentication');
});

test('mixed heading with one identifier and no visible password is identifier-first', () => {
  const email = field('e', 'email-identifier');
  const hiddenPassword = field('p', 'current-password', { visibleAtCollection: false });
  for (const fields of [[email], [email, hiddenPassword]]) {
    const group = classifyGroup(fields, { text: ['Sign in or create account', 'Continue'] });
    assert.equal(group.selectedFlow, 'identifier-first');
    assert.equal(group.need, 'identifier-only');
    assert.deepEqual(group.blockers, []);
    // The list fill for this step writes only the identifier, never the hidden password.
    assert.deepEqual(assignFields(group, 'identifier').assignments, [{ handle: 'e', role: 'email-identifier', source: 'username' }]);
  }
  // Login and register words in separate texts are not a mixed heading.
  assert.equal(classifyGroup([email], { text: ['Sign in', 'Create account'] }).selectedFlow, 'non-authentication');
  assert.equal(classifyGroup([email], { text: ['Create account', 'Continue'] }).selectedFlow, 'non-authentication');
  // A mixed heading with a visible current password is a login, not a contradiction.
  const login = classifyGroup([email, field('p', 'current-password')], { text: ['Sign in or create account'] });
  assert.equal(login.selectedFlow, 'login');
  assert.deepEqual(assignFields(login, 'login').assignments.map((entry) => entry.handle), ['e', 'p']);
});

test('a rule-assigned identifier overrides a non-authentication context result', () => {
  const targeted = field('e', 'email-identifier', { featureIds: ['rule:targeted'] });
  for (const text of [['Create account'], ['Sign in or create account'], []]) {
    const group = classifyGroup([targeted], { text });
    assert.equal(group.selectedFlow, 'identifier-first', text.join(' '));
    assert.deepEqual(assignFields(group, 'identifier').assignments.map((entry) => entry.handle), ['e']);
  }
  // With a visible current password the same rule gives a login that fills both.
  const withPassword = classifyGroup([targeted, field('p', 'current-password')], { text: ['Create account'] });
  assert.equal(withPassword.selectedFlow, 'login');
  assert.deepEqual(assignFields(withPassword, 'login').assignments.map((entry) => entry.handle), ['e', 'p']);
  // A hidden rule target never counts: it is not visible, so it is not active.
  const hiddenTarget = field('e', 'email-identifier', { featureIds: ['rule:targeted'], visibleAtCollection: false });
  assert.equal(classifyGroup([hiddenTarget], { text: ['Sign in'] }).selectedFlow, 'non-authentication');
});

test('search-only page and real registration are never turned into a sign-in fill', () => {
  const search = field('q', 'other', { inputType: 'search' });
  for (const text of [['Sign in'], ['Sign in or create account']]) {
    const group = classifyGroup([search], { text });
    assert.equal(group.selectedFlow, 'non-authentication');
    assert.deepEqual(assignFields(group, 'identifier').assignments, []);
  }
  // A search control carrying a targeted marker still has no identifier role.
  const targetedSearch = field('q', 'other', { inputType: 'search', featureIds: ['rule:targeted'] });
  assert.equal(classifyGroup([targetedSearch], { text: ['Sign in'] }).selectedFlow, 'non-authentication');
  const registration = classifyGroup(
    [field('u', 'username'), field('n', 'new-password'), field('c', 'confirm-new-password')],
    { text: ['Create account'] },
  );
  assert.equal(registration.selectedFlow, 'registration');
  assert.equal(registration.need, 'new-secret-requested');
});

test('submit accessible name uses value or own text, then aria-label, then labelledby, then title', () => {
  assert.equal(pickAccessibleSubmitName('Continue', 'Sign in', ['Labelled'], 'Titled'), 'Continue');
  assert.equal(pickAccessibleSubmitName('', 'Sign in', ['Labelled'], 'Titled'), 'Sign in');
  assert.equal(pickAccessibleSubmitName('   ', '  ', ['Continue'], 'Titled'), 'Continue');
  assert.equal(pickAccessibleSubmitName('', null, [], 'Continue'), 'Continue');
  assert.equal(pickAccessibleSubmitName('', null, [], null), '');
  assert.equal(pickAccessibleSubmitName('  ', ' ', [' ', ''], '  '), '');
  // Several labelledby references join with a space; empty parts are skipped.
  assert.equal(pickAccessibleSubmitName('', null, ['  ', 'Sign', '', 'in'], null), 'Sign in');
});

test('submit accessible name caps each part at 128 characters', () => {
  assert.equal(pickAccessibleSubmitName('x'.repeat(200), null, [], null).length, 128);
  assert.equal(pickAccessibleSubmitName('', 'y'.repeat(200), [], null).length, 128);
  assert.equal(pickAccessibleSubmitName('', null, ['z'.repeat(200)], null).length, 128);
  assert.equal(pickAccessibleSubmitName('', null, [], 'w'.repeat(200)).length, 128);
  assert.equal(pickAccessibleSubmitName('', null, ['a'.repeat(100), 'b'.repeat(100)], null).length, 128);
});

const otpFeatures = (overrides: Record<string, unknown> = {}) => ({ ...features(''), ...overrides });
const observationFrom = (handle: string, result: RoleResult, overrides: Partial<FieldObservation> = {}): FieldObservation => ({
  handle, rootHandle: 'root', nativeFormHandle: 'form', groupHandle: 'group', revision: 1,
  elementKind: 'input', inputType: 'text', autocomplete: parseAutocomplete(null),
  featureIds: result.featureIds, roleScores: result.roleScores, semanticRole: result.semanticRole,
  editable: true, visibleAtCollection: true, emptyAtCollection: true, requiredByMarkup: false, ...overrides,
});

test('single-field OTP evidence from autocomplete, labels, compound id, data-form-type and number type', () => {
  const expected = [
    features('', 'one-time-code'),
    features('2FA code'),
    features('One-time code', null, 'number'),
    { ...otpFeatures(), identifiers: ['mfaCode'] },
    { ...otpFeatures(), formTypes: ['otp'] },
    features('totp-code'),
  ];
  for (const feature of expected) assert.equal(classifyField(feature as never).semanticRole, 'otp', JSON.stringify(feature));
  assert(classifyField({ ...otpFeatures(), formTypes: ['otp'] } as never).featureIds.includes('sawf-otp'));
  const totp = classifyField(features('TOTP code'));
  assert.equal(totp.semanticRole, 'otp');
  assert(totp.featureIds.includes('label-otp'));
  // "security code" is OTP only outside a payment/card context.
  assert.equal(classifyField(features('Security code')).semanticRole, 'otp');
});

test('compound id/name ending in an OTP word becomes otp', () => {
  for (const name of ['mfaCode', 'mfa_code', '2facode', 'twoFactor', 'two_factor_code', 'verificationCode', 'one_time_code', 'authCode', 'otp_code', 'user_totp', 'loginOtc']) {
    assert.equal(compoundOtpIdentifier(name), true, name);
  }
  for (const name of ['code', 'phone', 'totally', 'otpa', 'user_otpx', '']) assert.equal(compoundOtpIdentifier(name), false, name);
  assert(classifyField({ ...otpFeatures(), identifiers: ['mfa_code'] } as never).semanticRole === 'otp');
});

test('weak code/token votes and shape meet the OTP threshold only together', () => {
  // inputmode numeric + maxlength 6 + name "code": 15 shape + 10 weak = 25.
  const shapeWeak = classifyField({ ...otpFeatures(), identifiers: ['code'], inputMode: 'numeric', maxLength: 6 } as never);
  assert.equal(shapeWeak.semanticRole, 'otp');
  assert(shapeWeak.featureIds.includes('otp-shape') && shapeWeak.featureIds.includes('otp-weak'));
  // name "code" without shape stays unassigned.
  assert.equal(classifyField({ ...otpFeatures(), identifiers: ['code'] } as never).semanticRole, null);
  // Shape alone never sets a role.
  const shapeOnly = classifyField({ ...otpFeatures(), inputMode: 'numeric', maxLength: 6 } as never);
  assert.equal(shapeOnly.semanticRole, null);
  assert(shapeOnly.featureIds.includes('otp-shape'));
});

test('otp, totp and otc id/name evidence counts; a bare mfa/tfa/2fa toggle does not', () => {
  // otp, totp, otc and the otp-0 / otp_0 slot names are real field handles.
  for (const name of ['otp', 'totp', 'otc', 'otp-0', 'otp_5']) {
    assert.equal(classifyField({ ...otpFeatures(), identifiers: [name] } as never).semanticRole, 'otp', name);
  }
  // A bare mfa, tfa or 2fa can name an account settings toggle, so it needs a partner.
  for (const name of ['mfa', 'tfa', '2fa', 'mfa-0']) {
    assert.equal(classifyField({ ...otpFeatures(), identifiers: [name] } as never).semanticRole, null, name);
  }
  // A descriptive or compound name keeps the OTP role, as does a numeric shape.
  assert.equal(classifyField({ ...otpFeatures(), identifiers: ['mfa_code'] } as never).semanticRole, 'otp');
  assert.equal(classifyField({ ...otpFeatures(), identifiers: ['user_totp'] } as never).semanticRole, 'otp');
  assert.equal(classifyField({ ...otpFeatures(), identifiers: ['verificationCode'] } as never).semanticRole, 'otp');
});

test('a bare numeric field is promoted to otp only under a challenge heading', () => {
  const shapeOnly = classifyField({ ...otpFeatures(), inputMode: 'numeric', maxLength: 6 } as never, { text: ['Two-factor authentication'] });
  assert.equal(shapeOnly.semanticRole, null);
  const promoted = classifyGroup([observationFrom('otp', shapeOnly)], { text: ['Two-factor authentication'] });
  assert.equal(promoted.selectedFlow, 'otp-challenge');
  assert.equal(promoted.fields[0]!.semanticRole, 'otp');
  assert(promoted.fields[0]!.featureIds.includes('context-otp'));
  const unlabelled = classifyGroup([observationFrom('otp', shapeOnly)], { text: ['Contact us'] });
  assert.equal(unlabelled.fields[0]!.semanticRole, null);
});

test('masked Authenticator code is otp, never the saved password', () => {
  const role = classifyField(features('Authenticator code', null, 'password'));
  assert.equal(role.semanticRole, 'otp');
  assert.notEqual(role.semanticRole, 'current-password');
  const group = classifyGroup([observationFrom('otp', role, { inputType: 'password' })], { text: ['Authenticator code'] });
  assert.equal(group.selectedFlow, 'otp-challenge');
  assert.deepEqual(assignFields(group, 'otp').assignments.map((entry) => entry.source), ['otp']);
});

test('delivered and authenticator group flags are exposed without changing roles', () => {
  const role = classifyField(features('', 'one-time-code'));
  const otp = observationFrom('otp', role);
  const sms = classifyGroup([otp], { text: ['Enter the code we sent by SMS', 'Resend code'] });
  assert(sms.delivered === true);
  assert(sms.authenticator === false);
  assert.equal(sms.selectedFlow, 'otp-challenge');
  const app = classifyGroup([otp], { text: ['Enter the code from your authenticator app'] });
  assert(app.authenticator === true);
  assert(app.delivered === false);
  const fallback = classifyGroup([otp], { text: ['Enter the code from your authenticator app', 'Send a code by email instead'] });
  assert(fallback.authenticator === true && fallback.delivered === true);
  assert.equal(fallback.fields[0]!.semanticRole, 'otp');
  // A masked contact in the group text counts as delivered.
  assert.equal(classifyGroup([otp], { text: ['We sent a code to ***1234'] }).delivered, true);
});

test('backup codes are recovery; a recovery link beside an OTP field keeps the field otp', () => {
  assert.equal(classifyField(features('Backup code')).semanticRole, 'recovery-code');
  const otp = observationFrom('otp', classifyField(features('', 'one-time-code')));
  const group = classifyGroup([otp], { text: ['Enter your code', 'Use a recovery code instead'] });
  assert.equal(group.selectedFlow, 'otp-challenge');
  assert.equal(group.fields[0]!.semanticRole, 'otp');
});

test('negatives stay out of the OTP role', () => {
  // Phone number (tel, maxlength 10) under a verify heading.
  const phone = classifyField({ ...otpFeatures(), labels: ['Phone number'], inputType: 'tel', maxLength: 10 } as never, { text: ['Verify your account'] });
  assert.notEqual(phone.semanticRole, 'otp');
  assert(phone.featureIds.includes('otp-veto'));
  assert.equal(classifyGroup([observationFrom('phone', phone)], { text: ['Verify your account'] }).selectedFlow, 'non-authentication');
  // ZIP (5 digits) and promo code are other.
  assert.equal(classifyField({ ...otpFeatures(), labels: ['ZIP'], inputMode: 'numeric', maxLength: 5 } as never).semanticRole, 'other');
  assert.equal(classifyField(features('Promo code')).semanticRole, 'other');
  // Product-code search box.
  assert.equal(classifyField(features('Product code', null, 'search')).semanticRole, 'other');
  // CVC labelled "security code" in a payment form.
  assert.equal(classifyField(features('Security code', null, 'password'), { text: ['Payment'] }).semanticRole, 'other');
  // Four PIN boxes keep the pin role.
  const pins = [0, 1, 2, 3].map((index) => observationFrom(`pin${index}`, classifyField(features('Account PIN')), { inputType: 'password' }));
  for (const pin of pins) assert.equal(pin.semanticRole, 'pin');
  assert.equal(classifyGroup(pins, { text: ['Verify'] }).selectedFlow, 'non-authentication');
});

test('segmented runs accept 4-10 boxes and ignore hidden or submit controls', () => {
  for (const length of [4, 5, 6, 7, 8, 9, 10]) {
    const entries = Array.from({ length }, (_, index) => ({ kind: 'box' as const, type: 'text', shape: true, otpEvidence: index === 0 }));
    assert.deepEqual([...selectSlotRun(entries, false)], Array.from({ length }, (_, index) => index));
  }
  // Out-of-range runs are rejected.
  assert.deepEqual(selectSlotRun(Array.from({ length: 3 }, () => ({ kind: 'box' as const, type: 'text', otpEvidence: true })), true), []);
  assert.deepEqual(selectSlotRun(Array.from({ length: 11 }, () => ({ kind: 'box' as const, type: 'text', otpEvidence: true })), true), []);
  // Hidden CSRF and submit controls sit between boxes without breaking the run.
  const entries = [
    { kind: 'box' as const, type: 'text', otpEvidence: true }, { kind: 'box' as const, type: 'text' },
    { kind: 'ignore' as const }, { kind: 'box' as const, type: 'text' }, { kind: 'box' as const, type: 'text' },
    { kind: 'ignore' as const }, { kind: 'box' as const, type: 'text' },
  ];
  assert.deepEqual([...selectSlotRun(entries, false)], [0, 1, 3, 4, 6]);
});

test('segmented runs confirm on shape with context, reject mixed types, and abstain on two runs', () => {
  // Shape-only boxes confirm when the group has a challenge heading or one run.
  const shapeOnly = Array.from({ length: 6 }, () => ({ kind: 'box' as const, type: 'text', shape: true }));
  assert.deepEqual([...selectSlotRun(shapeOnly, false)], [0, 1, 2, 3, 4, 5]);
  // Mixed types break into single-box runs: no OTP.
  const mixed = Array.from({ length: 6 }, (_, index) => ({ kind: 'box' as const, type: index % 2 ? 'tel' : 'text', otpEvidence: true }));
  assert.deepEqual(selectSlotRun(mixed, true), []);
  // Two confirmed runs are ambiguous: no assignment.
  const twoRuns = [...Array.from({ length: 4 }, () => ({ kind: 'box' as const, type: 'text', otpEvidence: true })), { kind: 'break' as const },
    ...Array.from({ length: 4 }, () => ({ kind: 'box' as const, type: 'text', otpEvidence: true }))];
  assert.deepEqual(selectSlotRun(twoRuns, true), []);
  // Non-box controls (split phone/date fields) break runs.
  assert.deepEqual(selectSlotRun([{ kind: 'break' }, { kind: 'break' }, { kind: 'break' }], true), []);
});

const noAuto = parseAutocomplete('off');
const identifier = (overrides: Partial<FieldObservation> = {}) => field('u', 'username', { autocomplete: noAuto, ...overrides });

test('auto-fill needs real login evidence, not the lone-identifier popup rule alone', () => {
  // A login word in the context.
  assert.equal(classifyGroup([identifier()], { text: ['Sign in'], hasSubmit: true }).autoFill, true);
  // The identifier-login-name feature alone is not auto-fill evidence.
  assert.equal(classifyGroup([identifier({ featureIds: ['identifier-login-name'] })], { text: [], hasSubmit: true }).autoFill, false);
  // The feature together with a login word is.
  assert.equal(classifyGroup([identifier({ featureIds: ['identifier-login-name'] })], { text: ['Sign in'], hasSubmit: true }).autoFill, true);
  // autocomplete=username.
  assert.equal(classifyGroup([field('u', 'username')], { text: [], hasSubmit: true }).autoFill, true);
});

test('auto-fill accepts autocomplete email and webauthn tokens on a matching page', () => {
  const email = field('e', 'email-identifier', { autocomplete: parseAutocomplete('email') });
  assert.equal(classifyGroup([email], { text: [], hasSubmit: true, savedLoginMatches: true }).autoFill, true);
  const webauthn = identifier({ autocomplete: parseAutocomplete('username webauthn') });
  assert.equal(classifyGroup([webauthn], { text: [], hasSubmit: true, savedLoginMatches: true }).autoFill, true);
});

test('the lone-identifier rule alone offers the popup but never auto-fills', () => {
  const group = classifyGroup([identifier()], { text: [], hasSubmit: true, savedLoginMatches: true });
  assert.equal(group.selectedFlow, 'identifier-first');
  assert.equal(group.autoFill, false);
});

test('a password step is never auto-filled', () => {
  const group = classifyGroup([identifier(), field('p', 'current-password')], { text: ['Sign in'] });
  assert.equal(group.selectedFlow, 'login');
  assert.equal(group.autoFill, false);
});

test('a box with a negative word never auto-fills even with a login word', () => {
  for (const text of [['Sign in', 'Promo'], ['Sign in', 'Cupón'], ['Sign in', 'Gutschein'], ['Sign in', 'Промокод'],
    ['Sign in', 'Contact'], ['Sign in', 'Comment'], ['Sign in', 'buscar'], ['Sign in', 'Newsletter']]) {
    assert.equal(classifyGroup([identifier()], { text, hasSubmit: true }).autoFill, false, text.join(' '));
  }
});

test('a subscribe or register submit never auto-fills even with a login word', () => {
  for (const submit of [['Subscribe'], ['Suscribirse'], ['Abonnieren'], ["S'abonner"], ['Sign up'], ['Register']]) {
    assert.equal(classifyGroup([identifier()], { text: ['Sign in'], hasSubmit: true, submitText: submit }).autoFill, false, submit[0]);
  }
});
