import { EMPTY_LINE, EXTENSION_VERSION, OTP_DELIVERED_HINT, OTP_EMPTY_LINE, OTP_ROW_PREFIX, PIN_NEEDED_HINT, explain, explainOutcome, jevLine, jevOffered, jevSignInLine, matchesLine, parseJevReply, parseMatchesReply, parseOutcome, parseStatus, popupGroup, type FrameSummary, type PopupSnapshot, type Status } from './protocol.js';
import { renderMatches } from './matches-ui.js';

const statusView = document.getElementById('status')!;
const forms = document.getElementById('forms')!;
const jev = document.getElementById('jev')!;
const jevNote = document.getElementById('jev-note')!;
const vaultState = document.getElementById('vault-state')!;
const itemCount = document.getElementById('item-count') as HTMLElement;
/** The last Ask Jev answer. It is plain text. It stays until the next ask or refresh. */
let jevLines: string[] = [];
/** After a pick the popup stays up only long enough to show an early host
 * error. A later approval result belongs to Dux, and the Dux panel covers the
 * popup on a desktop, so the popup then closes itself. */
const EARLY_ERROR_WINDOW_MS = 500;
const refresh = document.getElementById('refresh') as HTMLButtonElement;
const closeButton = document.getElementById('close') as HTMLButtonElement;
let busy = false;
/** A state push that arrives while a pick or ask is in flight is kept and
 * applied when the busy work ends, so the view never stays stale. */
let pendingState = false;
/** The status of the latest state push. It decides whether the deferred
 * reload must hide a stale list: a lock or a lost host. A benign PIN change
 * keeps the fill result on screen. */
let pendingStatus: unknown = null;
/** Version 1 fills saved logins only. Password creation and change are not offered. */
const fillable = new Set(['login', 'identifier-first', 'reauthentication']);
/** A frame offers a list when it has one of these flows. OTP challenge is the
 * one-time code mode of the list. */
const listFlows = new Set([...fillable, 'otp-challenge']);

function send(body: Readonly<Record<string, unknown>>): Promise<unknown> {
  return chrome.runtime.sendMessage({ version: EXTENSION_VERSION, ...body });
}

function setStatus(text: string, level: 'info' | 'error' | 'warning'): void {
  statusView.textContent = text;
  statusView.className = text ? `notice notice-${level}` : 'notice';
}

/** A centred state screen, like the Dux StatusScreen: one icon and one line in
 * the main content area, used when there is no list to show. */
function renderState(text: string, level: 'info' | 'error' | 'locked' = 'info'): void {
  const state = document.createElement('p');
  state.setAttribute('role', 'status');
  state.className = level === 'info' ? 'state' : `state state-${level}`;
  state.textContent = text;
  forms.append(state);
}

/** Put keyboard focus on the first list row, like the Dux list. A call while
 * the popup window is not yet focused does not stick in Chromium, so this also
 * runs when the window gains focus and on the next frame. */
function focusFirstRow(): void {
  const rows = forms.querySelectorAll('[role="option"]');
  const row = rows[0] as HTMLElement | undefined;
  if (!row) return;
  rows.forEach((candidate, index) => candidate.setAttribute('aria-selected', index === 0 ? 'true' : 'false'));
  if (document.activeElement !== row) row.focus();
}

function vaultLabel(state: Status): string {
  if (!state.available) return 'Not connected';
  if (state.locked) return 'Vault locked';
  if (state.pin === 'needed') return 'PIN needed';
  return 'Ready';
}

/** The host of a frame origin for the row subtitle; the origin itself if the
 * URL cannot be parsed. */
function hostOf(origin: string): string {
  try { return new URL(origin).host || origin; } catch { return origin; }
}

function applyVaultState(value: unknown): void {
  try { vaultState.textContent = vaultLabel(parseStatus(value)); } catch { /* Keep the last label. */ }
}

/** The waiting view, like the Dux approval screen: a spinning refresh glyph,
 * the item name large and centred, and the waiting line (or the site after an
 * early error) small under it. */
function renderWaiting(name: string, site: string, waiting: boolean): void {
  const view = document.createElement('div');
  view.className = 'waiting';
  if (waiting) {
    const spinner = document.createElement('div');
    spinner.className = 'spinner';
    spinner.setAttribute('aria-hidden', 'true');
    view.append(spinner);
  }
  const title = document.createElement('h2');
  title.textContent = name;
  const where = document.createElement('p');
  where.textContent = waiting ? 'Waiting for approval in Dux Shell…' : site;
  view.append(title, where);
  forms.replaceChildren(view);
}

async function pick(context: unknown, groupHandle: string, itemId: string, name: string, site: string): Promise<void> {
  if (busy) return;
  busy = true;
  // The list is dropped as soon as a row is picked.
  renderWaiting(name, site, true);
  setStatus('Waiting for approval in Dux Shell…', 'info');
  // The worker owns the whole approve, release and commit flow, so closing the
  // popup never cancels it. Wait only for an early error (a broker refusal
  // before any Dux prompt, which arrives in milliseconds).
  const activation = send({ type: 'activate', context, groupHandle, itemId });
  const early = await Promise.race([
    activation.then(
      (value) => ({ settled: true as const, value }),
      () => ({ settled: false as const }),
    ),
    new Promise<{ settled: null }>((resolve) => {
      setTimeout(() => resolve({ settled: null }), EARLY_ERROR_WINDOW_MS);
    }),
  ]);
  // No early result: Dux shows the approval, and the page shows the fill. Close.
  if (early.settled === null) { window.close(); return; }
  if (early.settled === false) {
    renderWaiting(name, site, false);
    setStatus(explain('native-unavailable'), 'error');
    endBusy();
    return;
  }
  let outcome: ReturnType<typeof parseOutcome>;
  try { outcome = parseOutcome(early.value); }
  catch { outcome = { status: 'abstained' as const, reason: 'native-unavailable' }; }
  if (outcome.status === 'filled' || outcome.status === 'partial') { window.close(); return; }
  // An early error: keep the popup open and show the error once, in the notice.
  renderWaiting(name, site, false);
  setStatus(explainOutcome(outcome), 'error');
  endBusy();
}

/** Fill only the identifier field of an identifier-only step. The host releases
 * the username with no Dux prompt. The popup stays to show the result. */
async function pickIdentifier(context: unknown, groupHandle: string, itemId: string): Promise<void> {
  if (busy) return;
  busy = true;
  setStatus('Filling username…', 'info');
  try {
    const outcome = parseOutcome(await send({ type: 'activate-identifier', context, groupHandle, itemId }));
    if (outcome.status === 'filled' || outcome.status === 'partial') setStatus('Username filled.', 'info');
    else setStatus(explainOutcome(outcome), 'error');
  } catch { setStatus(explain('native-unavailable'), 'error'); }
  endBusy();
}

/** End a busy action and apply a state push that arrived during it. */
function endBusy(): void {
  busy = false;
  if (!pendingState) return;
  pendingState = false;
  let stale = false;
  try { const state = parseStatus(pendingStatus); stale = !state.available || state.locked; } catch { stale = true; }
  if (stale) void load();
}

/** Ask Jev for one frame. The worker asks the host, which holds the key. Then the
 * list shows again: the fields that Jev chose are now a sign-in form to fill. */
async function askJev(frame: FrameSummary): Promise<void> {
  if (busy) return;
  busy = true;
  jev.replaceChildren();
  setJevNote('Asking Jev…');
  try {
    const reply = parseJevReply(await send({ type: 'ask-jev', context: frame.context }));
    jevLines = 'code' in reply ? [explain(reply.code)] : [jevLine(reply), jevSignInLine(reply.signIn)];
  } catch { jevLines = [explain('jev-unavailable')]; }
  finally { busy = false; pendingState = false; }
  await load();
}

function setJevNote(text: string): void {
  jevNote.textContent = text;
}

function renderJev(frames: readonly FrameSummary[], state: Status): void {
  jev.replaceChildren();
  // Ask Jev writes through the host, so it is not offered while the vault is
  // locked (P6).
  if (state.locked) return;
  const offered = frames.filter((frame) => jevOffered(frame, fillable));
  for (const frame of offered) {
    const item = document.createElement('div');
    item.className = 'jev-item';
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'jev-button';
    button.setAttribute('aria-label', 'Ask Jev');
    const icon = document.createElement('span');
    icon.className = 'icon icon-robot';
    icon.setAttribute('aria-hidden', 'true');
    const label = document.createElement('span');
    label.textContent = 'Ask Jev';
    button.append(icon, label);
    button.title = 'Send the field names and labels of this page to Jev. No field value and no address is sent.';
    button.addEventListener('click', () => { void askJev(frame); });
    item.append(button);
    // With several frames, name the frame under each button so a click goes
    // to the frame the user means.
    if (offered.length > 1) {
      const origin = document.createElement('p');
      origin.className = 'jev-frame';
      origin.textContent = frame.context.frameOrigin;
      item.append(origin);
    }
    jev.append(item);
  }
  if (offered.length > 0) {
    const hint = document.createElement('p');
    hint.className = 'jev-caption';
    hint.textContent = 'Sends field names and labels to Jev. No values, no address.';
    jev.append(hint);
  }
}

async function load(): Promise<void> {
  setStatus('', 'info');
  forms.replaceChildren();
  jev.replaceChildren();
  setJevNote(jevLines.join('\n'));
  itemCount.hidden = true;
  itemCount.textContent = '';
  try {
    const snapshot = await send({ type: 'snapshot' }) as PopupSnapshot;
    const state = parseStatus(snapshot.status);
    vaultState.textContent = vaultLabel(state);
    if (!state.available) { renderState(explain('native-unavailable'), 'error'); return; }
    let shown = false;
    let listShown = false;
    let itemTotal = 0;
    let ambiguous = false;
    for (const frame of snapshot.frames) {
      const group = popupGroup(frame, listFlows);
      if (!group) {
        if (frame.groups.some((candidate) => listFlows.has(candidate.flow))) ambiguous = true;
        continue;
      }
      shown = true;
      const site = frame.context.frameOrigin;
      const host = hostOf(frame.context.frameOrigin);
      const otp = group.flow === 'otp-challenge';
      const reply = parseMatchesReply(await send({ type: otp ? 'otp-matches' : 'matches', context: frame.context }));
      const stateLine = 'code' in reply ? matchesLine(reply) : reply.items.length === 0 ? (otp ? OTP_EMPTY_LINE : EMPTY_LINE) : null;
      if (stateLine !== null) {
        // No list for this frame: show it as a centred state screen instead of
        // an empty section, as the Dux StatusScreen does.
        // A locked vault uses the red error colour like Dux; a missing form is
        // not a failure, so it keeps the neutral info icon (P4).
        const level = 'code' in reply ? (reply.code === 'vault-locked' ? 'locked' : 'error') : 'info';
        renderState(stateLine, level);
        continue;
      }
      const section = document.createElement('section');
      section.className = 'card';
      const title = document.createElement('h2');
      const body = document.createElement('div');
      if (otp) {
        title.textContent = 'One-time code';
        renderMatches(document, body, reply, {
          labelPrefix: OTP_ROW_PREFIX,
          emptyLine: OTP_EMPTY_LINE,
          icon: 'otp',
          subtitle: `One-time code · ${host}`,
          onPick: (itemId) => {
            const name = 'items' in reply ? reply.items.find((item) => item.id === itemId)?.name ?? '' : '';
            void pick(frame.context, group.groupHandle, itemId, name, site);
          },
          onClose: () => window.close(),
        });
        section.append(title, body);
        if (group.delivered) {
          const hint = document.createElement('p');
          hint.className = 'hint warning';
          hint.textContent = OTP_DELIVERED_HINT;
          section.append(hint);
        }
      } else {
        const identifierOnly = group.flow === 'identifier-first' && group.identifier && !group.password;
        title.textContent = 'Sign in';
        renderMatches(document, body, reply, {
          icon: identifierOnly ? 'identifier' : 'login',
          subtitle: `${identifierOnly ? 'Username' : 'Login'} · ${host}`,
          onPick: (itemId) => {
            const name = 'items' in reply ? reply.items.find((item) => item.id === itemId)?.name ?? '' : '';
            if (identifierOnly) void pickIdentifier(frame.context, group.groupHandle, itemId);
            else void pick(frame.context, group.groupHandle, itemId, name, site);
          },
          onClose: () => window.close(),
        });
        section.append(title, body);
      }
      forms.append(section);
      listShown = true;
      if ('items' in reply) itemTotal += reply.items.length;
    }
    if (!shown) renderState(explain(ambiguous ? 'ambiguous-group' : 'no-authentication-group'), ambiguous ? 'error' : 'info');
    if (state.pin === 'needed') {
      const hint = document.createElement('p');
      hint.className = 'hint';
      hint.textContent = PIN_NEEDED_HINT;
      forms.append(hint);
    }
    renderJev(snapshot.frames, state);
    if (listShown) {
      itemCount.textContent = `${itemTotal} item${itemTotal === 1 ? '' : 's'}`;
      itemCount.hidden = false;
    }
    // Keyboard focus starts on the first row, the Dux list behaviour.
    // Up/Down/Home/End move from there.
    focusFirstRow();
    requestAnimationFrame(focusFirstRow);
  } catch { renderState(explain('missing-permission'), 'error'); }
}

refresh.addEventListener('click', () => { jevLines = []; void load(); });
closeButton.addEventListener('click', () => window.close());
// When the popup window gains focus, put keyboard focus on the first row.
window.addEventListener('focus', focusFirstRow);
// The worker pushes a vault state change. Reload the view so the locked line,
// the PIN hint and the list follow the pushed state without a page reload.
chrome.runtime.onMessage.addListener((raw: unknown) => {
  if (!raw || typeof raw !== 'object' || (raw as { type?: unknown }).type !== 'state') return;
  pendingStatus = (raw as { status?: unknown }).status;
  applyVaultState(pendingStatus);
  if (busy) pendingState = true; else void load();
});
// Escape closes the popup when a row is not handling it (Dux Back behaviour).
// With focus outside an input, "r" refreshes. Ask Jev is a click per use.
document.addEventListener('keydown', (event) => {
  if (event.defaultPrevented) return;
  if (event.key === 'Escape') { window.close(); return; }
  const target = event.target as HTMLElement | null;
  const tag = target?.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) return;
  if (event.key === 'r') { event.preventDefault(); jevLines = []; void load(); }
});
void load();
