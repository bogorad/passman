import { EMPTY_LINE, EXTENSION_VERSION, OTP_DELIVERED_HINT, OTP_EMPTY_LINE, OTP_ROW_PREFIX, PIN_NEEDED_HINT, explain, explainOutcome, jevLine, jevOffered, jevSignInLine, matchesLine, parseJevReply, parseMatchesReply, parseOutcome, parseStatus, popupGroup, type FrameSummary, type PopupSnapshot, type Status } from './protocol.js';
import { renderMatches } from './matches-ui.js';

const statusView = document.getElementById('status')!;
const forms = document.getElementById('forms')!;
const jev = document.getElementById('jev')!;
const jevNote = document.getElementById('jev-note')!;
const vaultState = document.getElementById('vault-state')!;
/** The last Ask Jev answer. It is plain text. It stays until the next ask or refresh. */
let jevLines: string[] = [];
const refresh = document.getElementById('refresh') as HTMLButtonElement;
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
const flowNames: Readonly<Record<string, string>> = { login: 'Sign in', 'identifier-first': 'Fill username', reauthentication: 'Fill password' };

function send(body: Readonly<Record<string, unknown>>): Promise<unknown> {
  return chrome.runtime.sendMessage({ version: EXTENSION_VERSION, ...body });
}

function setStatus(text: string, level: 'info' | 'error' | 'warning'): void {
  statusView.textContent = text;
  statusView.className = text ? `notice notice-${level}` : 'notice';
}

/** A centred state screen, like the Dux StatusScreen: one icon and one line in
 * the main content area, used when there is no list to show. */
function renderState(text: string, level: 'info' | 'error' | 'warning' = 'info'): void {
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
  const row = forms.querySelector('[role="option"]') as HTMLElement | null;
  if (row && document.activeElement !== row) row.focus();
}

function vaultLabel(state: Status): string {
  if (!state.available) return 'Passman host not available';
  if (state.locked) return 'Vault locked';
  if (state.pin === 'needed') return 'PIN needed';
  return 'Ready';
}

function applyVaultState(value: unknown): void {
  try { vaultState.textContent = vaultLabel(parseStatus(value)); } catch { /* Keep the last label. */ }
}

/** The waiting and result view, like the Dux approval screen: spinner, the item
 * name large and centred, the site small under it, then the result line. */
function renderWaiting(name: string, site: string, result: string | null): void {
  const view = document.createElement('div');
  view.className = 'waiting';
  if (result === null) {
    const spinner = document.createElement('div');
    spinner.className = 'spinner';
    spinner.setAttribute('aria-hidden', 'true');
    view.append(spinner);
  }
  const title = document.createElement('h2');
  title.textContent = name;
  const where = document.createElement('p');
  where.textContent = site;
  view.append(title, where);
  if (result !== null) {
    const line = document.createElement('p');
    line.className = 'waiting-result';
    line.textContent = result;
    view.append(line);
  }
  forms.replaceChildren(view);
}

async function pick(context: unknown, groupHandle: string, itemId: string, name: string, site: string): Promise<void> {
  if (busy) return;
  busy = true;
  // The list is dropped as soon as a row is picked. Only the result stays.
  renderWaiting(name, site, null);
  setStatus('Waiting for approval in Dux Shell…', 'info');
  try {
    const outcome = parseOutcome(await send({ type: 'activate', context, groupHandle, itemId }));
    const ok = outcome.status === 'filled';
    const line = explainOutcome(outcome);
    setStatus(line, ok ? 'info' : 'error');
    renderWaiting(name, site, line);
  } catch {
    setStatus(explain('native-unavailable'), 'error');
    renderWaiting(name, site, explain('native-unavailable'));
  } finally { endBusy(); }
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
  jevNote.className = text ? 'notice notice-info' : 'notice';
}

function renderJev(frames: readonly FrameSummary[]): void {
  jev.replaceChildren();
  for (const frame of frames) {
    if (!jevOffered(frame, fillable)) continue;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'app-button';
    button.textContent = frame.context.frameOrigin === frame.context.topOrigin ? 'Ask Jev' : `Ask Jev — ${frame.context.frameOrigin}`;
    button.title = 'Send the field names and labels of this page to Jev. No field value and no address is sent.';
    button.addEventListener('click', () => { void askJev(frame); });
    jev.append(button);
  }
  if (jev.childElementCount) {
    const hint = document.createElement('p');
    hint.className = 'hint';
    hint.textContent = 'Ask Jev sends the names and labels of the input fields of this page to an outside service. It sends no value, no address and no site name.';
    jev.append(hint);
  }
}

async function load(): Promise<void> {
  setStatus('', 'info');
  forms.replaceChildren();
  jev.replaceChildren();
  setJevNote(jevLines.join('\n'));
  try {
    const snapshot = await send({ type: 'snapshot' }) as PopupSnapshot;
    const state = parseStatus(snapshot.status);
    vaultState.textContent = vaultLabel(state);
    if (!state.available) { renderState(explain('native-unavailable'), 'error'); return; }
    let shown = false;
    let ambiguous = false;
    for (const frame of snapshot.frames) {
      const group = popupGroup(frame, listFlows);
      if (!group) {
        if (frame.groups.some((candidate) => listFlows.has(candidate.flow))) ambiguous = true;
        continue;
      }
      shown = true;
      const suffix = frame.context.frameOrigin === frame.context.topOrigin ? '' : ` — ${frame.context.frameOrigin}`;
      const site = frame.context.frameOrigin;
      const otp = group.flow === 'otp-challenge';
      const reply = parseMatchesReply(await send({ type: otp ? 'otp-matches' : 'matches', context: frame.context }));
      const stateLine = 'code' in reply ? matchesLine(reply) : reply.items.length === 0 ? (otp ? OTP_EMPTY_LINE : EMPTY_LINE) : null;
      if (stateLine !== null) {
        // No list for this frame: show it as a centred state screen instead of
        // an empty section, as the Dux StatusScreen does.
        const level = 'code' in reply ? (reply.code === 'vault-locked' ? 'warning' : 'error') : 'info';
        renderState(stateLine, level);
        continue;
      }
      const section = document.createElement('section');
      section.className = 'card';
      const title = document.createElement('h2');
      const body = document.createElement('div');
      if (otp) {
        title.textContent = `One-time code${suffix}`;
        renderMatches(document, body, reply, {
          labelPrefix: OTP_ROW_PREFIX,
          emptyLine: OTP_EMPTY_LINE,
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
        title.textContent = `${flowNames[group.flow] ?? 'Sign in'}${suffix}`;
        renderMatches(document, body, reply, {
          onPick: (itemId) => {
            const name = 'items' in reply ? reply.items.find((item) => item.id === itemId)?.name ?? '' : '';
            void pick(frame.context, group.groupHandle, itemId, name, site);
          },
          onClose: () => window.close(),
        });
        section.append(title, body);
      }
      forms.append(section);
    }
    if (!shown) renderState(explain(ambiguous ? 'ambiguous-group' : 'no-authentication-group'), 'error');
    if (state.pin === 'needed') {
      const hint = document.createElement('p');
      hint.className = 'hint';
      hint.textContent = PIN_NEEDED_HINT;
      forms.append(hint);
    }
    renderJev(snapshot.frames);
    // Keyboard focus starts on the first row, the Dux list behaviour.
    // Up/Down/Home/End move from there.
    focusFirstRow();
    requestAnimationFrame(focusFirstRow);
  } catch { renderState(explain('missing-permission'), 'error'); }
}

refresh.addEventListener('click', () => { jevLines = []; void load(); });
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
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !event.defaultPrevented) window.close();
});
void load();
