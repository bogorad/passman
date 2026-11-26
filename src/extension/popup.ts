import { EXTENSION_VERSION, explain, parseMatchesReply, parseOutcome, parseStatus, type PopupSnapshot } from './protocol.js';
import type { ManualPreview } from '../rules/manual.js';
import { renderMatches } from './matches-ui.js';
import { installMappingUI } from './mapping-ui.js';

const status = document.getElementById('status')!;
const forms = document.getElementById('forms')!;
const refresh = document.getElementById('refresh') as HTMLButtonElement;
let busy = false;
let current: PopupSnapshot | null = null;
let manualSelection: ManualPreview | null = null;
const manualFrame = document.getElementById('manual-frame') as HTMLSelectElement;
const manualRole = document.getElementById('manual-role') as HTMLSelectElement;
const manualOverwrite = document.getElementById('manual-overwrite') as HTMLInputElement;
const manualDetail = document.getElementById('manual-detail')!;
const manualList = document.getElementById('manual-list')!;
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
    current = snapshot;
    manualFrame.replaceChildren();
    for (const frame of snapshot.frames) {
      const option = document.createElement('option');
      option.value = String(frame.context.frameId);
      option.textContent = frame.context.frameOrigin;
      manualFrame.append(option);
    }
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

function resetManual(): void {
  manualSelection = null; manualDetail.textContent = ''; manualList.replaceChildren();
}
/** Manual single field: preview without values, then pick a name, then confirm. */
document.getElementById('manual-preview')!.addEventListener('click', () => { void (async () => {
  if (busy) return;
  resetManual();
  const frame = current?.frames.find((item) => item.context.frameId === Number(manualFrame.value));
  if (!frame) { manualDetail.textContent = 'Select a field in a supported page first.'; return; }
  try {
    const preview = await send({ type: 'manual-preview', context: frame.context, role: manualRole.value,
      overwrite: manualOverwrite.checked ? 'explicitly-approved' : 'empty-only' }) as ManualPreview;
    if (!preview.selectionId) { manualDetail.textContent = 'The selected field does not match that role, or has changed.'; return; }
    manualSelection = preview;
    manualDetail.textContent = `${preview.role} in ${preview.frameOrigin}, inside ${preview.topOrigin}. ${preview.overwrite === 'empty-only' ? 'Existing values will be kept.' : 'The existing value will be replaced after host approval.'}`;
    const reply = parseMatchesReply(await send({ type: 'matches', context: frame.context }));
    renderMatches(document, manualList, reply, {
      onPick: (itemId) => { void confirmManual(itemId); },
      onClose: () => window.close(),
    });
  } catch { resetManual(); manualDetail.textContent = 'The selected field does not match that role, or has changed.'; }
})(); });
async function confirmManual(itemId: string): Promise<void> {
  const selected = manualSelection;
  if (busy || !selected) return;
  busy = true; manualSelection = null; manualList.replaceChildren();
  manualDetail.textContent = 'Waiting for approval in Dux Shell…';
  try {
    const result = parseOutcome(await send({ type: 'manual-confirm', selectionId: selected.selectionId, itemId }));
    manualDetail.textContent = explain(result.status === 'filled' || result.status === 'partial' ? result.status : result.reason);
  } catch { manualDetail.textContent = explain('native-unavailable'); }
  finally { busy = false; }
}
for (const control of [manualFrame, manualRole, manualOverwrite]) control.addEventListener('change', resetManual);
