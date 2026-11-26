import { EXTENSION_VERSION, explain, parseMatchesReply, parseOutcome, parseStatus, type PopupSnapshot } from './protocol.js';
import { renderMatches } from './matches-ui.js';
import { installMappingUI } from './mapping-ui.js';

const status = document.getElementById('status')!;
const forms = document.getElementById('forms')!;
const refresh = document.getElementById('refresh') as HTMLButtonElement;
let busy = false;
/** Version 1 fills saved logins only. Password creation and change are not offered. */
const fillable = new Set(['login', 'identifier-first', 'reauthentication']);
const flowNames: Readonly<Record<string, string>> = { login: 'Sign in', 'identifier-first': 'Fill username', reauthentication: 'Fill password' };

function send(body: Readonly<Record<string, unknown>>): Promise<unknown> {
  return chrome.runtime.sendMessage({ version: EXTENSION_VERSION, ...body });
}

async function pick(context: unknown, groupHandle: string, itemId: string): Promise<void> {
  if (busy) return;
  busy = true;
  // The list is dropped as soon as a row is picked. Only the result stays.
  forms.replaceChildren();
  status.textContent = 'Waiting for approval in Dux Shell…';
  try {
    const outcome = parseOutcome(await send({ type: 'activate', context, groupHandle, itemId }));
    status.textContent = explain(outcome.status === 'filled' || outcome.status === 'partial' ? outcome.status : outcome.reason);
  } catch { status.textContent = explain('native-unavailable'); }
  finally { busy = false; }
}

async function load(): Promise<void> {
  status.textContent = '';
  forms.replaceChildren();
  try {
    const snapshot = await send({ type: 'snapshot' }) as PopupSnapshot;
    const state = parseStatus(snapshot.status);
    if (!state.available) { status.textContent = explain('native-unavailable'); return; }
    let shown = false;
    for (const frame of snapshot.frames) {
      const groups = frame.groups.filter((group) => fillable.has(group.flow));
      if (!groups.length) continue;
      const reply = parseMatchesReply(await send({ type: 'matches', context: frame.context }));
      for (const group of groups) {
        shown = true;
        const section = document.createElement('section');
        const title = document.createElement('h2');
        const flowName = flowNames[group.flow] ?? 'Sign in';
        title.textContent = frame.context.frameOrigin === frame.context.topOrigin ? flowName : `${flowName} — ${frame.context.frameOrigin}`;
        const body = document.createElement('div');
        section.append(title, body);
        forms.append(section);
        renderMatches(document, body, reply, {
          onPick: (itemId) => { void pick(frame.context, group.groupHandle, itemId); },
          onClose: () => window.close(),
        });
      }
    }
    if (!shown) status.textContent = explain('no-authentication-group');
  } catch { status.textContent = explain('missing-permission'); }
}

installMappingUI(document.getElementById('mappings')!, (body) => send(body));
refresh.addEventListener('click', () => { void load(); });
void load();
