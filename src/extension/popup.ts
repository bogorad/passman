import { EXTENSION_VERSION, explain, explainOutcome, jevLine, jevOffered, jevSignInLine, parseJevReply, parseMatchesReply, parseOutcome, parseStatus, popupGroup, type FrameSummary, type PopupSnapshot } from './protocol.js';
import type { ManualPreview } from '../rules/manual.js';
import { renderMatches } from './matches-ui.js';
import { installMappingUI } from './mapping-ui.js';

const status = document.getElementById('status')!;
const forms = document.getElementById('forms')!;
const jev = document.getElementById('jev')!;
const jevNote = document.getElementById('jev-note')!;
/** The last Ask Jev answer. It is plain text. It stays until the next ask or refresh. */
let jevLines: string[] = [];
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
    status.textContent = explainOutcome(outcome);
  } catch { status.textContent = explain('native-unavailable'); }
  finally { busy = false; }
}

/** Ask Jev for one frame. The worker asks the host, which holds the key. Then the
 * list shows again: the fields that Jev chose are now a sign-in form to fill. */
async function askJev(frame: FrameSummary): Promise<void> {
  if (busy) return;
  busy = true;
  jev.replaceChildren();
  jevNote.textContent = 'Asking Jev…';
  try {
    const reply = parseJevReply(await send({ type: 'ask-jev', context: frame.context }));
    jevLines = 'code' in reply ? [explain(reply.code)] : [jevLine(reply), jevSignInLine(reply.signIn)];
  } catch { jevLines = [explain('jev-unavailable')]; }
  finally { busy = false; }
  await load();
}

function renderJev(frames: readonly FrameSummary[]): void {
  jev.replaceChildren();
  for (const frame of frames) {
    if (!jevOffered(frame, fillable)) continue;
    const button = document.createElement('button');
    button.type = 'button';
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
  status.textContent = '';
  forms.replaceChildren();
  jev.replaceChildren();
  jevNote.textContent = jevLines.join('\n');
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
    let ambiguous = false;
    for (const frame of snapshot.frames) {
      const fillableGroups = frame.groups.filter((group) => fillable.has(group.flow));
      if (!fillableGroups.length) continue;
      const group = popupGroup(frame, fillable);
      if (!group) { ambiguous = true; continue; }
      const reply = parseMatchesReply(await send({ type: 'matches', context: frame.context }));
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
    if (!shown) status.textContent = explain(ambiguous ? 'ambiguous-group' : 'no-authentication-group');
    renderJev(snapshot.frames);
  } catch { status.textContent = explain('missing-permission'); }
}

installMappingUI(document.getElementById('mappings')!, (body) => send(body));
refresh.addEventListener('click', () => { jevLines = []; void load(); });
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
    manualDetail.textContent = explainOutcome(result);
  } catch { manualDetail.textContent = explain('native-unavailable'); }
  finally { busy = false; }
}
for (const control of [manualFrame, manualRole, manualOverwrite]) control.addEventListener('change', resetManual);
