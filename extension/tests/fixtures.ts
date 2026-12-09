import { corpus, type ScenarioId } from './corpus.js';

/** Deliberately synthetic strings. They cannot authenticate to any service. */
export const synthetic = Object.freeze({
  username: 'fixture-person@example.invalid',
  savedPassword: 'fixture-current-NOT-A-CREDENTIAL-827!',
  generatedPassword: 'fixture-new-NOT-A-CREDENTIAL-941!',
  otp4: '0123', otp6: '012345', otp8: '01234567',
  recoveryCode: 'fixture-recovery-NOT-A-CREDENTIAL',
});

export interface FixturePage {
  readonly id: ScenarioId;
  readonly variant: string;
  readonly html: string;
  /** Ordered steps the owning behavior test must perform and assert. */
  readonly driverSteps: readonly string[];
  /** Page-owned mutations are callable only in this synthetic fixture. */
  readonly mutations: readonly string[];
}

const control = (id: string, label: string, attrs = '', fixtureField = id) =>
  `<label for="${id}">${label}</label><input id="${id}" data-fixture-field="${fixtureField}" ${attrs}>`;
const user = () => control('user', 'Username', 'autocomplete="username"');
const password = () => control('password', 'Password', 'type="password" autocomplete="current-password"');
const login = (body = user() + password(), attrs = '') =>
  `<form id="login" ${attrs}><h2>Sign in</h2>${body}<button id="submit" type="submit">Sign in</button></form>`;
const newPassword = () => control('new', 'New password', 'type="password" autocomplete="new-password"');
const confirm = () => control('confirm', 'Confirm new password', 'type="password" autocomplete="new-password"');
const change = () => `<form id="change"><h2>Change password</h2>${password()}${newPassword()}${confirm()}<button>Change password</button></form>`;
const otp = (id = 'f1') => control(id, 'One-time verification code', 'autocomplete="one-time-code" inputmode="numeric"', 'otp');
const slots = (length: number, prefix = 'otp') =>
  `<fieldset aria-label="One-time verification code">${Array.from({ length }, (_, n) => control(`slot-${prefix === 'otp' ? '' : `${prefix}-`}${n}`, `Code digit ${n + 1}`, `inputmode="numeric" maxlength="1"${n === 0 ? ' autocomplete="one-time-code"' : ''}`, `${prefix}-${n}`)).join('')}</fieldset>`;
const shadowSetup = (mode: 'open' | 'closed', inner = login(), host = 'host') =>
  `document.getElementById(${JSON.stringify(host)}).attachShadow({mode:${JSON.stringify(mode)}}).innerHTML=${JSON.stringify(inner)};`;

/** Russian table forms with no label elements. The row text is the only label.
 * Ids are neutral on purpose: the name attribute must carry the evidence. */
function russianTable(variant: string): { body: string; setup: string } {
  const row = (label: string, input: string) => `<tr><td>${label}</td><td>${input}</td></tr>`;
  const submit = (value: string) => `<tr><td colspan=2><input class=button type=submit name="submit" value="${value}"></td></tr>`;
  switch (variant) {
    case 'russian-table':
      return {
        body: '<form action="misc.cgi" method="post"><input type=hidden name="action" value="dologin"><table><tr><td colspan=2><b>Введите Ваши данные для входа</b></td></tr>'
          + row('Введите Ваше имя', '<input type=text id="who" name="inmembername" value="" size=20>')
          + row('Введите Ваш пароль', '<input type=password id="secret" name="inpassword" value="" size=20><input type=hidden name="ref" value="https://example.test/board.cgi">')
          + submit('Вход') + '</table></form>',
        setup: 'var el=document.querySelector(\'input[name="inpassword"]\'); if(el) el.setAttribute(\'name\', el.getAttribute(\'name\')+"9d13");',
      };
    case 'russian-registration':
      return {
        body: '<form action="register.cgi" method="post"><table>'
          + row('Ваше имя', '<input type=text id="r1" name="x1">') + row('Логин', '<input type=text id="r2" name="x2">')
          + row('Пароль', '<input type=password id="r3" name="x3">') + row('Повторите пароль', '<input type=password id="r4" name="x4">')
          + submit('Регистрация') + '</table></form>',
        setup: '',
      };
    case 'captcha-row':
      return {
        body: '<form action="misc.cgi" method="post"><table>'
          + row('Введите код с картинки', '<input type=text id="c1" name="captcha_login">') + row('Пароль', '<input type=password id="p1" name="pw">')
          + submit('Вход') + '</table></form>',
        setup: '',
      };
    default:
      return {
        body: '<form action="misc.cgi" method="post"><table>'
          + row('Поиск по форуму', '<input type=text id="s1" name="searchuser">') + row('Пароль', '<input type=password id="p1" name="pw">')
          + submit('Вход') + '</table></form>',
        setup: '',
      };
  }
}

export function fixturePage(id: ScenarioId, variant: string): FixturePage {
  const spec = corpus.find((row) => row.id === id);
  if (!spec || !spec.variants.includes(variant)) throw new Error(`Unknown fixture ${id}/${variant}`);
  let body = login();
  let setup = '';
  let css = '';
  const mutations: Record<string, string> = {};
  const steps = ['Load the fixture in the actual extension-enabled Chromium context.', 'Observe through the production collector; page DOM is not authorization.'];

  switch (id) {
    case 'F02': body = login(control('x17', '', 'name="a13" autocomplete="username"') + control('z42', '', 'name="b16" type="password" autocomplete="current-password"')); break;
    case 'F03': body = login(control('user', 'Username') + control('password', 'Password', 'type="password"')); break;
    case 'F04': body = `<label for="user">Username</label><label for="password">Password</label><label for="unrelated">Search</label>` + login('<input id="user" data-fixture-field="user"><input id="password" data-fixture-field="password" type="password">') + '<input id="unrelated" type="search">'; break;
    case 'F05':
      if (variant === 'floating-label') {
        body = login('<label class="float"><span class="row"><input id="user" data-fixture-field="user" autocomplete="username"></span><span>Username</span></label>'
          + '<label class="float"><span class="row"><input id="password" data-fixture-field="password" type="password" autocomplete="current-password"></span><span>Password</span></label>');
        css = '.float .row{opacity:0}.float:focus-within .row{opacity:1}';
      } else body = login('<label>Username<input id="user" data-fixture-field="user"></label><label>Password<input id="password" data-fixture-field="password" type="password"></label>');
      break;
    case 'F06':
      body = variant === 'aria-label'
        ? login('<input id="user" aria-label="Username"><input id="password" type="password" aria-label="Password">')
        : login('<span id="account">Account</span><span id="name">username</span><span id="secret">Password</span><input id="user" aria-labelledby="account name"><input id="password" type="password" aria-labelledby="secret">');
      if (variant === 'bounded-references') setup = 'for(let n=0;n<200;n++){const s=document.createElement("span");s.id="label"+n;s.textContent="x".repeat(1000);document.body.append(s);document.getElementById("user").setAttribute("aria-labelledby",document.getElementById("user").getAttribute("aria-labelledby")+" "+s.id);}';
      break;
    case 'F07': body = '<div id="host"></div><div id="other"></div>'; setup = shadowSetup('open', '<label for="same">Username</label><input id="same"><input type="password" autocomplete="current-password">') + shadowSetup('open', '<label for="same">Search products</label><input id="same" type="search">', 'other'); break;
    case 'F08': body = login(control('user', 'Username', 'autocomplete="username"') + password()); break;
    case 'F09': mutations.reveal = 'document.getElementById("password").type="text";'; mutations.reclassify = 'document.getElementById("password").autocomplete="one-time-code";history.pushState({},"","?step=otp");'; steps.push('Collect the password role, run reveal, recollect.', ...(variant === 'reveal-then-reclassify' ? ['Run reclassify; the former password role must not persist.'] : [])); break;
    case 'F10':
      body = variant === 'masked-authenticator'
        ? `<form><h2>Verification</h2>${control('f1', 'Authenticator code', 'type="password"', 'otp')}</form>`
        : `<form><h2>Verification</h2>${control('f1', 'One-time code', 'type="password" autocomplete="one-time-code"', 'otp')}</form>`;
      break;
    case 'F11': body = variant === 'lone-search'
      ? `<form><h2>Search</h2><label for="q">Search products</label><input id="q" data-fixture-field="q" name="q" type="search"><button type="submit">Search</button></form>`
      : variant === 'required-search' ? `<form><h2>Search</h2>${control('query', 'Search products', 'type="search" required')}</form>` : variant === 'required-contact' ? `<form><h2>Contact us</h2>${control('email', 'Contact email', 'type="email" required')}</form>` : `<form><h2>Payment</h2>${control('cvc', 'Card security code', 'type="password" required autocomplete="cc-csc"')}</form>`; break;
    case 'F12': body = login(control('user', 'Username', 'autocomplete="off"') + control('password', 'Password', 'type="password" autocomplete="off"'), 'autocomplete="off"'); break;
    case 'F13': body = login(control('user', 'Username', 'autocomplete="username"') + control('password', 'Password', `type="password" autocomplete="${variant === 'unknown-token' ? 'imaginary current-password' : variant === 'wrong-token-order' ? 'current-password section-login' : 'current-password new-password'}"`)); break;
    case 'F14': body = variant === 'sectioned' ? login(control('user', '', 'autocomplete="section-login username"') + control('password', '', 'type="password" autocomplete="section-login current-password"')) : login(control('user', 'Username', `autocomplete="${variant === 'webauthn-last' ? 'username webauthn' : 'webauthn username'}"`)); break;
    case 'F15':
      if (['russian-table', 'russian-registration', 'captcha-row', 'search-row'].includes(variant)) ({ body, setup } = russianTable(variant));
      else if (variant === 'russian-tab-login' || variant === 'russian-tab-tie') {
        // esia-like: the visible label is a div, name holds text, id is "login".
        const aria = variant === 'russian-tab-login' ? 'Введите телефон, электронную почту или СНИЛС' : 'Введите телефон или СНИЛС';
        body = `<form id="esia-form"><div>Логин или эл. почта</div><input id="login" data-fixture-field="login" name="Эл. почта" aria-label="${aria}"><div>Пароль</div><input id="password" data-fixture-field="password" type="password" aria-label="Пароль"><button id="submit" type="submit">Войти</button></form>`;
      } else if (variant === 'tie-registration') {
        body = `<form id="signup"><h2>Create account</h2><input id="login" data-fixture-field="user" name="email" aria-label="Account">${newPassword()}${confirm()}<button type="submit">Create account</button></form>`;
      } else body = variant === 'negative-near-match' ? `<form><h2>Buscar contacto</h2>${control('search', 'Nombre de producto', 'type="search"')}</form>` : login(control('user', 'Nombre de usuario') + control('password', variant === 'spanish' ? 'Contraseña' : 'Password', 'type="password"'));
      break;
    case 'F16':
      if (variant === 'fieldset-per-input' || variant === 'search-fieldset') {
        const wrap = (inner: string) => `<div><div><div><fieldset>${inner}</fieldset></div></div></div>`;
        const email = wrap('<input id="email" data-fixture-field="email" aria-label="Correo electrónico">');
        const secret = wrap('<input id="password" data-fixture-field="password" type="password" aria-label="Contraseña">');
        const search = variant === 'search-fieldset' ? '<div><fieldset><input id="search" data-fixture-field="search" type="search" aria-label="Search"></fieldset></div>' : '';
        body = `<div id="app"><div><div>${search}${email}${secret}<div role="button" tabindex="0">ENTRAR</div></div></div></div>`;
      } else if (variant === 'react-controlled-name' || variant === 'react-placeholder-flip' || variant === 'name-change') {
        // A controlled-input framework (pepephone-like): every input event rewrites attributes of the
        // input in one synchronous batch. The page ends with the values it began with.
        const wrap = (inner: string, legend: string) => `<div><div><fieldset><legend><span>${legend}</span></legend><div>${inner}</div></fieldset></div></div>`;
        const named = variant === 'name-change' ? ' name="email"' : '';
        body = `<div id="app">${wrap(`<input id="email" data-fixture-field="email" type="email" autocomplete="email" aria-label="Email" placeholder=""${named}>`, 'Email')}`
          + `${wrap('<input id="password" data-fixture-field="password" type="password" autocomplete="current-password" aria-label="Contraseña" placeholder="">', 'Contraseña')}`
          + '<div role="button" tabindex="0">ENTRAR</div></div>';
        if (variant === 'react-controlled-name') {
          setup = 'for(const input of document.querySelectorAll("input"))input.addEventListener("input",()=>{input.name="";input.removeAttribute("name");});';
        } else if (variant === 'react-placeholder-flip') {
          setup = 'for(const input of document.querySelectorAll("input")){input.addEventListener("focus",()=>input.removeAttribute("placeholder"));input.addEventListener("input",()=>input.removeAttribute("placeholder"));input.addEventListener("blur",()=>input.setAttribute("placeholder",""));}';
        } else mutations.rename = 'document.getElementById("email").name="q";';
      } else if (variant === 'newsletter-fieldset') {
        body = '<div><fieldset><legend>Newsletter</legend><input id="newsletter" data-fixture-field="newsletter" type="email" aria-label="Email"><button type="button">Subscribe</button></fieldset>'
          + `<fieldset><legend>Sign in</legend>${control('email', 'Email', 'type="email"')}${password()}<button type="button">Sign in</button></fieldset></div>`;
      } else if (variant === 'role-button-context') {
        body = '<div><div><fieldset><input id="email" data-fixture-field="email" aria-label="Correo electrónico"></fieldset><div role="button" tabindex="0">ENTRAR</div></div></div>';
      } else body = login(control('user', 'Username', `class="${variant === 'utility-class' ? 'duration-300 transition-opacity' : 'layout-alpha'}"`) + password());
      break;
    case 'G01': body = `<div role="dialog" aria-label="Sign in"><h2>Sign in</h2>${user()}${password()}<button>Sign in</button></div><input type="search" aria-label="Outside search">`; break;
    case 'G02': body = login() + `<form id="second"><h2>Other account sign in</h2>${control('user2', 'Username', 'autocomplete="username"')}${control('password2', 'Password', 'type="password" autocomplete="current-password"')}<button>Sign in</button></form>`; steps.push(`Select ${variant === 'select-first' ? 'login' : variant === 'select-second' ? 'second' : 'neither'} group through extension-owned UI.`); break;
    case 'G03': body = login() + `<form id="signup"><h2>Create account</h2>${control('signup-email', 'Email', 'autocomplete="email"')}${newPassword()}<button>Create account</button></form>`; break;
    case 'G04': body = variant === 'lone-newsletter'
      ? `<form id="news"><h2>Newsletter</h2><label for="email">Email</label><input id="email" data-fixture-field="email" name="email" type="email"><button type="submit">Subscribe</button></form>`
      : `<form id="news"><h2>Newsletter</h2>${control('newsletter', 'Email', 'type="email" autocomplete="email"')}<button>Subscribe</button></form>${login()}`; break;
    case 'G05': body = control('user', 'Username', 'autocomplete="username" form="login"') + login(password()); break;
    case 'G06': body = login() + '<button id="external-submit" form="login">External sign in</button>'; steps.push('Fill the selected form; assert submit count stays zero.'); break;
    case 'G07': body = `<form id="giant"><section id="first-panel"><h2>Account one sign in</h2>${user()}${password()}</section><section id="second-panel"><h2>Account two sign in</h2>${control('user2', 'Username', 'autocomplete="username"')}${control('password2', 'Password', 'type="password" autocomplete="current-password"')}</section></form>`; break;
    case 'G08': body = login(user() + (variant === 'checkbox-between' ? '<input type="checkbox" aria-label="Remember me">' : variant === 'search-between' ? '<input type="search" aria-label="Search">' : otp()) + password()); break;
    case 'G09': body = `<form><h2>Confirm your password</h2><p>Signed in as fixture-person@example.invalid</p>${password()}</form>`; break;
    case 'G10': body = login(control('user', 'Username') + control('alternate', 'Username') + password()); steps.push(variant === 'explicit-identifier' ? 'Select one identifier explicitly and verify only it is assigned.' : 'Do not select an identifier; require ambiguity.'); break;
    case 'G11': body = variant === 'four-passwords' ? login([0, 1, 2, 3].map((n) => control(`secret${n}`, `Secret ${n}`, 'type="password"')).join('')) : change() + `<form>${control('otp', 'One-time code', 'type="password" autocomplete="one-time-code"')}</form>`; break;
    case 'G12': body = login() + '<form id="other"></form><div id="new-parent"></div>'; mutations.move = variant === 'native-owner-change' ? 'document.getElementById("user").setAttribute("form","other");' : 'document.getElementById("new-parent").append(document.getElementById("password"));'; steps.push('Prepare the selected group, run move, then attempt the old plan.'); break;
    case 'S01': body = `<form><h2>Create account</h2>${user()}${newPassword()}</form>`; break;
    case 'S02': body = `<form><h2>Create account</h2>${newPassword()}${confirm()}</form>`; break;
    case 'S03': case 'P01': case 'P02': body = change(); break;
    case 'S04': body = `<form><h2>Reset password</h2>${newPassword()}${confirm()}</form>`; break;
    case 'S05': case 'S06': case 'S07':
      if (id === 'S05' && variant === 'lone-identifier') {
        body = '<h1>Verifica tu identidad</h1><input id="doc" data-fixture-field="user" name="userLoginId" placeholder="Introduce tu Nº de documento" maxlength="50"><button id="submit" type="submit">Validar</button>';
        steps.push('Lone identifier step with no form and no label; expect identifier-first with a username role.');
        break;
      }
      if (id === 'S05' && variant === 'lone-identifier-prefilled') {
        // Same lone identifier step, but the user already typed a value, so an
        // automatic fill must not overwrite it.
        body = '<h1>Verifica tu identidad</h1><input id="doc" data-fixture-field="user" name="userLoginId" value="typed-by-the-user" maxlength="50"><button id="submit" type="submit">Validar</button>';
        steps.push('Lone identifier step with a non-empty field; expect identifier-first with a username role.');
        steps.push('Auto-fill must leave the typed value unchanged and send no approval.');
        break;
      }
      body = login(user()); mutations.next = variant === 'full-navigation-step' ? 'location.assign("?id=G09&variant=reauthentication");' : `document.getElementById("login").innerHTML=${JSON.stringify(`<h2>Enter password</h2><p>${id === 'S07' ? 'different-person' : 'fixture-person'}@example.invalid</p>${password()}`)};`; steps.push('Select account and fill identifier; run next; require fresh password-step authorization.'); break;
    case 'S08': mutations.fail = 'const p=document.createElement("p");p.setAttribute("role","alert");p.textContent="Incorrect password";document.getElementById("login").append(p);'; steps.push('Perform a selected fill; run fail; attempt a user-triggered retry; inspect host update history.'); break;
    case 'S09': {
      const single: Record<string, string> = {
        'leading-zero': `<form><h2>Verification</h2>${otp()}</form>`,
        'autocomplete-only': '<form><h2>Verification</h2><input id="f1" data-fixture-field="otp" autocomplete="one-time-code"></form>',
        'label-2fa': `<form><h2>Verification</h2>${control('f1', '2FA code', '', 'otp')}</form>`,
        'id-mfa': '<form><h2>Verification</h2><input id="f1" data-fixture-field="otp" name="mfaCode"></form>',
        'data-form-type-otp': '<form><h2>Verification</h2><input id="f1" data-fixture-field="otp" data-form-type="otp"></form>',
        'number-one-time': `<form><h2>Verification</h2>${control('f1', 'One-time code', 'type="number"', 'otp')}</form>`,
        'numeric-heading': '<form><h2>Two-factor authentication</h2><input id="f1" data-fixture-field="otp" inputmode="numeric" maxlength="6"></form>',
        'code-inputmode': '<form><h2>Verification</h2><input id="f1" data-fixture-field="otp" name="code" inputmode="numeric" maxlength="6"></form>',
        'code-no-shape': '<form><h2>Verification</h2><input id="f1" data-fixture-field="otp" name="code"></form>',
        'name-otp-heading': '<form><h2>Two-factor authentication</h2><label for="f1">Code</label><input id="f1" data-fixture-field="otp" name="otp"></form>',
        'name-totp': '<form><h2>Verification</h2><input id="f1" data-fixture-field="otp" name="totp"></form>',
        'authenticator-phone': '<form><h2>Verification</h2><label for="f1">Enter the code from the authenticator app on your phone</label><input id="f1" data-fixture-field="otp"></form>',
      };
      body = single[variant] ?? single['leading-zero']!;
      if (variant === 'leading-zero') steps.push('Fill synthetic.otp6 as a string and compare exact observable value without logging it.');
      break;
    }
    case 'S10': {
      const otpBoxes = (length: number, attrs: (n: number) => string) =>
        Array.from({ length }, (_, n) => `<input id="slot-${n}" data-fixture-field="otp-${n}" ${attrs(n)}>`).join('');
      if (variant === 'five-slots') body = slots(5);
      else if (variant === 'seven-slots') body = slots(7);
      else if (variant === 'ten-slots') body = slots(10);
      else if (variant === 'hidden-csrf') body = `<form><h2>Verification</h2>${slots(6)}<input type="hidden" name="csrf" value="x"></form>`;
      else if (variant === 'submit-input') body = `<form><h2>Verification</h2>${slots(6)}<input type="submit" value="Verify"></form>`;
      else if (variant === 'numeric-heading') body = `<form><h2>Enter the verification code</h2>${otpBoxes(6, () => 'inputmode="numeric" pattern="[0-9]"')}</form>`;
      else if (variant === 'mixed-type') body = `<form><h2>Verification</h2>${otpBoxes(6, (n) => `type="${n % 2 ? 'tel' : 'text'}" inputmode="numeric" maxlength="1"`)}</form>`;
      else if (variant === 'first-slot-autocomplete') body = `<form><h2>Verification</h2>${otpBoxes(6, (n) => `inputmode="numeric" maxlength="1"${n === 0 ? ' autocomplete="one-time-code"' : ''}`)}</form>`;
      else if (variant === 'name-otp-slots') body = `<form><h2>Verification</h2>${otpBoxes(6, (n) => `type="text" maxlength="1" name="otp-${n}"`)}</form>`;
      else body = slots(variant === 'four-slots' ? 4 : variant === 'eight-slots' ? 8 : 6);
      steps.push(variant === 'length-mismatch' ? 'Attempt an eight-character code in six slots; assert no truncation.' : 'Fill the matching synthetic code; assert order, length, and leading zero.');
      break;
    }
    case 'S11': body = slots(6, 'first') + slots(6, 'second'); steps.push('Select second component; first must remain empty.'); break;
    case 'S12': {
      const simple: Record<string, string> = {
        'recovery-code': 'Recovery code', otp: 'One-time code', pin: 'Account PIN', cvc: 'Card security code', 'postal-code': 'Postal code',
      };
      if (variant in simple) {
        body = `<form><h2>${variant === 'cvc' || variant === 'postal-code' ? 'Payment' : 'Verify account'}</h2>${control('challenge', simple[variant]!, `type="${variant === 'pin' || variant === 'cvc' ? 'password' : 'text'}"`)}</form>`;
      } else if (variant === 'sms-resend') body = `<form><h2>Verification</h2>${otp()}<div role="button" tabindex="0">Resend code</div></form>`;
      else if (variant === 'authenticator-app') body = `<form><h2>Enter the code from your authenticator app</h2>${otp()}</form>`;
      else if (variant === 'totp-sms-fallback') body = `<form><h2>Authenticator verification</h2>${otp()}<div role="button" tabindex="0">Send code via SMS</div></form>`;
      else if (variant === 'recovery-link') body = `<form><h2>Verification</h2>${otp()}<div role="button" tabindex="0">Use a recovery code</div></form>`;
      else if (variant === 'verify-phone') body = `<form><h2>Verify your account</h2>${control('phone', 'Phone number', 'type="tel" maxlength="10" autocomplete="tel"')}</form>`;
      else if (variant === 'zip-five-digit') body = `<form><h2>Address</h2>${control('zip', 'ZIP', 'inputmode="numeric" maxlength="5"')}</form>`;
      else if (variant === 'payment-security-code') body = `<form><h2>Payment</h2>${control('cvc', 'Security code', 'type="password"')}</form>`;
      else if (variant === 'product-code-search') body = `<form><h2>Catalog</h2>${control('q', 'Product code', 'type="search"')}</form>`;
      else if (variant === 'promo-code') body = `<form><h2>Checkout</h2>${control('promo', 'Promo code')}</form>`;
      else if (variant === 'lone-coupon') body = `<form><h2>Checkout</h2><label for="coupon">Coupon code</label><input id="coupon" data-fixture-field="coupon" name="coupon"><button type="submit">Apply</button></form>`;
      else if (variant === 'split-phone') body = `<form><h2>Phone</h2>${['p1', 'p2', 'p3'].map((id, n) => control(id, '', `maxlength="${[3, 3, 4][n]}"`)).join('')}</form>`;
      else if (variant === 'split-date') body = `<form><h2>Date</h2>${['d1', 'd2', 'd3'].map((id, n) => control(id, '', `maxlength="${[2, 2, 4][n]}"`)).join('')}</form>`;
      else if (variant === 'pin-boxes') body = `<form><h2>Enter PIN</h2>${[0, 1, 2, 3].map((n) => control(`pin${n}`, 'PIN', 'inputmode="numeric" maxlength="1"')).join('')}</form>`;
      else if (variant === 'passcode-login') body = `<form><h2>Sign in</h2>${user()}<label for="pass">Passcode</label><input id="pass" data-fixture-field="pass" name="passcode" type="password"></form>`;
      else if (variant === 'passcode-autocomplete') body = `<form><h2>Sign in</h2>${user()}<label for="pass">Passcode</label><input id="pass" data-fixture-field="pass" name="passcode" type="password" autocomplete="current-password"></form>`;
      break;
    }
    case 'D01': case 'D02': body = '<div id="host"></div>'; setup = shadowSetup(id === 'D02' ? 'closed' : 'open'); break;
    case 'D03': body = '<div id="host"></div>'; setup = shadowSetup('closed'); steps.push(`Supply an ${variant === 'throwing-probe' ? 'adapter probe that throws' : 'adapter without the closed-root capability'}; verify skip and no repeated probe loop.`); break;
    case 'D04': body = '<div id="host" tabindex="0"></div>'; mutations.attach = shadowSetup('open'); steps.push('Complete the initial scan, run attach, then use the bounded revisit or focus repair.'); break;
    case 'D05': body = '<div id="host"></div>'; setup = variant === 'nested-roots' ? shadowSetup('open', '<div id="inner"></div>') + `document.getElementById("host").shadowRoot.getElementById("inner").attachShadow({mode:"open"}).innerHTML=${JSON.stringify(login())};` : ''; if (variant === 'assigned-slots') { body = `<div id="host"><label slot="label">Username</label><input slot="field" id="user" autocomplete="username"></div>`; setup = shadowSetup('open', '<div role="group"><slot name="label"></slot><slot name="field"></slot></div>'); } break;
    case 'D06': body = '<div id="host" aria-label="Username" name="username"></div>'; setup = shadowSetup('open', '<input id="user">'); break;
    case 'D07': body = '<div id="host" aria-label="Account password"></div>'; setup = shadowSetup('open', '<input id="first"><input id="second">'); break;
    case 'D08': body = `<div id="host">${user()}</div><div id="other"></div>`; setup = shadowSetup('open', '<slot></slot>') + shadowSetup('open', '<slot name="alternate"></slot>', 'other'); mutations.move = variant === 'move-between-groups' ? 'document.getElementById("other").append(document.getElementById("user"));' : 'document.getElementById("user").slot="alternate";'; steps.push('Collect, run move, then try the former handle and group.'); break;
    case 'D09': mutations.change = variant === 'type-change' ? 'document.getElementById("password").type="hidden";' : 'document.getElementById("password").autocomplete="new-password";'; steps.push('Collect, run change, then inspect the refreshed classification.'); break;
    case 'D10': body = login(control('user', 'Username') + control('password', 'Password', 'type="text"')); mutations.change = 'document.querySelector("label[for=password]").textContent="One-time verification code";'; steps.push('Collect label evidence, run change, and recollect without adding inputs.'); break;
    case 'D11': setup = 'document.getElementById("password").addEventListener("focus",event=>{const replacement=document.createElement("input");replacement.id="replacement";replacement.type="password";event.target.replaceWith(replacement);},{once:true});'; steps.push('Prepare a fill then focus its password target; assert replacement requires fresh validation.'); break;
    case 'D12': setup = 'document.getElementById("user").addEventListener("input",()=>{const replacement=document.createElement("input");replacement.id="replacement";replacement.type="password";document.getElementById("password").replaceWith(replacement);},{once:true});'; steps.push('Fill the first assignment; its input handler replaces the next target; assert no second write.'); break;
    case 'D13': body += '<div id="feed"></div>'; mutations.start = 'window.fixtureTimer=setInterval(()=>{const n=document.createElement("span");n.textContent="unrelated";const feed=document.getElementById("feed");feed.replaceChildren(n);},1);'; mutations.stop = 'clearInterval(window.fixtureTimer);'; steps.push('Measure focused-group response and scan counters during start; run stop in cleanup.'); break;
    case 'D14': steps.push('Prepare a grant; navigate to a second fixture; go back; record pageshow.persisted; assert stale grant rejection.'); break;
    case 'D15': steps.push(`Observe listeners/roots, ${variant === 'reload' ? 'reload the installed extension' : 'disconnect its document port'}, reconnect, then assert cleanup and single registration.`); break;
    case 'D16': body = variant === 'canvas' ? '<h2>Canvas login</h2><canvas id="editor" aria-label="Password" tabindex="0"></canvas>' : '<h2>Custom login</h2><div id="editor" role="textbox" aria-label="Password" tabindex="0"></div>'; break;
    case 'V01': css = variant === 'hidden' ? '#password{display:none}' : variant === 'transparent' ? '#password{opacity:0}' : variant === 'clipped' ? '#password{clip-path:inset(100%)}' : '#password{position:absolute;left:-10000px}'; break;
    case 'V02': setup = variant === 'inert' ? 'document.getElementById("login").inert=true;' : `document.getElementById("password").${variant === 'readonly' ? 'readOnly' : 'disabled'}=true;`; break;
    case 'V03': css = '#login{position:relative}label[for=password]{position:absolute;top:145px;left:12px;z-index:2;background:white}'; break;
    case 'V04': case 'V05': body += id === 'V05' && variant === 'forged-tag' ? '<passsman-overlay id="cover">Page-owned cover</passsman-overlay>' : `<div id="${id === 'V05' ? 'passsman-overlay' : 'cover'}">Page-owned cover</div>`; css = '#cover,#passsman-overlay{position:fixed;inset:0;z-index:2147483647;background:rgba(255,255,255,.05)}'; break;
    case 'V06': mutations.hide = 'document.getElementById("password").hidden=true;'; steps.push('Prepare and approve; run hide; attempt commit.'); break;
    case 'V07': setup = 'document.getElementById("password").maxLength=8;'; steps.push('Attempt the longer synthetic saved password; reject incompatibility without transforming it.'); break;
    case 'V08': if (variant === 'existing-value') setup = 'document.getElementById("user").value="synthetic-user-edit";'; mutations.edit = 'document.getElementById("user").value="synthetic-late-edit";document.getElementById("user").dispatchEvent(new Event("input",{bubbles:true}));'; steps.push(variant === 'explicit-overwrite' ? 'Obtain an explicitly-approved overwrite grant and verify only approved targets change.' : 'Use empty-only authorization; preserve the existing or late user edit.'); break;
    case 'A04': case 'A05': case 'A07': case 'A13': body = '<h2>Embedding document</h2><iframe id="recipient" title="Identity provider"></iframe><iframe id="other-frame" title="Unapproved frame"></iframe>'; steps.push('Navigate frames to two independent loopback listener origins; browser-owned context must supply effective ports.', id === 'A05' ? 'Host explicitly approves both embedding and frame origins before direct delivery.' : 'Do not approve the unselected frame.'); break;
    case 'A06': body = variant === 'opaque-frame' ? '<iframe id="recipient" sandbox="allow-scripts" srcdoc="<input type=password>"></iframe>' : variant === 'srcdoc' ? '<iframe id="recipient" srcdoc="<input type=password>"></iframe>' : '<iframe id="recipient" src="about:blank"></iframe>'; break;
    case 'A08': mutations.reload = 'location.reload();'; steps.push('Prepare and approve, reload the same URL, then attempt the old grant.'); break;
    case 'A14': mutations.change = variant === 'action-change' ? 'document.getElementById("login").action="https://not-approved.example.invalid/collect";' : 'document.getElementById("submit").setAttribute("formaction","https://not-approved.example.invalid/collect");'; steps.push('Prepare and approve, run change, then assert reassessment and zero submissions.'); break;
    case 'A16': mutations.forge = variant === 'synthetic-click' ? 'document.querySelector("button").dispatchEvent(new MouseEvent("click",{bubbles:true}));' : 'window.postMessage({type:"approve",granted:true,itemId:"synthetic-item"},location.origin);'; steps.push('Run forge without extension or host user approval; assert zero grants and zero vault queries.'); break;
    case 'P03': body = login() + `<form id="challenge">${otp()}</form>`; break;
    case 'P08': body = login(control('first', 'Password', 'type="password" class="mapped-field"') + control('second', 'Password', 'type="password" class="mapped-field"')); steps.push('Install an exact-origin rule targeting .mapped-field; require nonunique-match refusal.'); break;
  }

  if (id.startsWith('A')) steps.push(`Use the real frame/authorization driver for ${variant}; assert: ${spec.requiredOutcome}`);
  if (id.startsWith('P')) steps.push(`Use a synthetic native host and selected-account lifecycle driver for ${variant}; assert: ${spec.requiredOutcome}`);
  if (id.startsWith('S')) steps.push('Use a host-approved synthetic operation; inspect correct source-to-role assignment and no forbidden writes.');

  const actionFunctions = Object.entries(mutations).map(([name, code]) => `${JSON.stringify(name)}:function(){${code}}`).join(',');
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Passsman fixture ${id}/${variant}</title><style>body{font:16px sans-serif;margin:24px}form,fieldset,[role=dialog]{margin:16px;padding:16px;border:1px solid #888;max-width:400px}label,input,button{display:block;margin:8px}input{width:240px;height:28px}iframe{width:500px;height:400px}${css}</style></head><body>${body}<script>window.fixtureSubmitCount=0;document.addEventListener('submit',event=>{event.preventDefault();window.fixtureSubmitCount++;});window.fixtureActions={${actionFunctions}};${setup}</script></body></html>`;
  return { id, variant, html, driverSteps: steps, mutations: Object.keys(mutations) };
}

/** Metamorphic operations are fixture code, never remotely downloaded rules. */
export const metamorphicMutations = {
  'rename-meaningless-classes': 'document.querySelectorAll("input").forEach((input,n)=>{input.className="fixture-opaque-"+n;});',
  'insert-decoy-form': 'const form=document.createElement("form");form.innerHTML="<h2>Newsletter</h2><input type=email aria-label=Email><button>Subscribe</button>";document.body.prepend(form);',
  'add-hidden-clone': 'const original=document.querySelector("input[type=password]");if(original){const clone=original.cloneNode(true);clone.removeAttribute("id");clone.hidden=true;original.after(clone);}',
  'switch-current-to-new': 'document.querySelectorAll("input[autocomplete=current-password]").forEach(input=>{input.autocomplete="new-password";});',
} as const;
