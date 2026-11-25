import { EXTENSION_VERSION, explain, parseOutcome, parseStatus, record, type PopupSnapshot } from './protocol.js';
import { installMappingUI } from './mapping-ui.js';
import type { ManualPreview } from '../rules/manual.js';

const status = document.getElementById('status')!;
const forms = document.getElementById('forms')!;
const pending = document.getElementById('pending')!;
const toggle = document.getElementById('toggle') as HTMLButtonElement;
const refresh = document.getElementById('refresh') as HTMLButtonElement;
let busy = false;
let current: PopupSnapshot | null = null;
let manualSelection: ManualPreview | null = null;
const manualFrame = document.getElementById('manual-frame') as HTMLSelectElement;
const manualRole = document.getElementById('manual-role') as HTMLSelectElement;
const manualOverwrite = document.getElementById('manual-overwrite') as HTMLInputElement;
const manualDetail = document.getElementById('manual-detail')!;
const manualConfirm = document.getElementById('manual-confirm') as HTMLButtonElement;
const flowNames: Readonly<Record<string, string>> = { login: 'Sign in', 'identifier-first': 'Fill username', reauthentication: 'Fill password', registration: 'Create password', 'password-reset': 'Reset password', 'password-change': 'Change password', 'otp-challenge': 'Fill one-time code', 'recovery-challenge': 'Recovery code', ambiguous: 'Unclear form' };
const captureFlows = new Set(['login', 'reauthentication', 'registration', 'password-reset', 'password-change']);

function outcomeCopy(value: unknown): string {
  const result = record(value, ['status', 'reason', 'completedHandles']);
  if (result.status === 'flow-pending') return 'Credentials are waiting for your save decision. The host will confirm any write.';
  if (result.status === 'flow-saved') return 'The host confirmed that the credentials were saved.';
  if (result.status === 'flow-discarded') return 'The pending credentials were discarded. Values already on the page remain there.';
  const outcome = parseOutcome(value);
  return explain(outcome.status === 'filled' || outcome.status === 'partial' ? outcome.status : outcome.reason);
}

function flowButton(container: HTMLElement, label: string, message: Readonly<Record<string, unknown>>, disabled: boolean): void {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = label;
  button.disabled = disabled;
  button.addEventListener('click', () => { void action(async () => {
    status.textContent = outcomeCopy(await chrome.runtime.sendMessage({ version: EXTENSION_VERSION, ...message }));
  }, true); });
  container.append(button);
}

async function load(): Promise<void> {
  try {
    const snapshot = await chrome.runtime.sendMessage({ version: EXTENSION_VERSION, type: 'snapshot' }) as PopupSnapshot;
    current = snapshot;
    const state = parseStatus(snapshot.status);
    status.textContent = state.available ? (state.locked ? 'Vault locked. Choose a form for host approval and PIN entry.' : 'Vault unlocked. Choose a form for host approval.') : explain('native-unavailable');
    toggle.disabled = busy || state.locked || !state.available;
    toggle.textContent = 'Lock vault';
    forms.replaceChildren();
    manualFrame.replaceChildren();
    for (const frame of snapshot.frames) {
      const option = document.createElement('option');
      option.value = String(frame.context.frameId);
      option.textContent = frame.context.frameOrigin;
      manualFrame.append(option);
      const section = document.createElement('section');
      const title = document.createElement('h2');
      title.textContent = frame.context.frameOrigin === frame.context.topOrigin ? frame.context.frameOrigin : `${frame.context.frameOrigin} inside ${frame.context.topOrigin}`;
      section.append(title);
      if (!frame.groups.length) {
        const empty = document.createElement('p'); empty.textContent = 'No supported sign-in form was found. Manual field selection is available below.';
        section.append(empty);
      }
      for (const group of frame.groups) {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = `${flowNames[group.flow] ?? 'Select form'} (${group.fieldCount} fields)`;
        button.disabled = busy || !state.available || group.flow === 'ambiguous' || group.flow === 'recovery-challenge';
        button.addEventListener('click', () => {
          void action(async () => {
            status.textContent = outcomeCopy(await chrome.runtime.sendMessage({ version: EXTENSION_VERSION, type: 'activate', context: frame.context, groupHandle: group.groupHandle }));
          }, true);
        });
        section.append(button);
        if (captureFlows.has(group.flow)) flowButton(section, 'Capture entered credentials', {
          type: 'capture', context: frame.context, groupHandle: group.groupHandle,
        }, busy || !state.available);
      }
      forms.append(section);
    }
    if (!snapshot.frames.length) forms.textContent = explain('no-authentication-group');
    pending.replaceChildren();
    pending.hidden = !snapshot.pending.length;
    if (snapshot.pending.length) {
      const heading = document.createElement('h2');
      heading.textContent = 'Pending credentials';
      const detail = document.createElement('p');
      detail.textContent = 'Check what happened on the website before saving. The host asks you to confirm the account and the write.';
      pending.append(heading, detail);
    }
    for (const item of snapshot.pending) {
      const entry = document.createElement('section');
      const title = document.createElement('h3');
      title.textContent = `${flowNames[item.authFlow] ?? 'Selected form'} — ${item.context.frameOrigin}`;
      const detail = document.createElement('p');
      detail.textContent = item.state === 'generated'
        ? 'The host holds the generated password. Capture the current fields before saving.'
        : 'The host holds the captured credentials. Choose how to save them, or discard them.';
      entry.append(title, detail);
      const disabled = busy || !state.available || item.expiresAt <= Date.now();
      if (item.state === 'generated') flowButton(entry, 'Capture current fields', {
        type: 'capture', context: item.context, groupHandle: item.groupHandle,
      }, disabled);
      if (item.state === 'captured') {
        for (const [decision, label] of [['save', 'Save new account'], ['update', 'Update selected account']] as const) {
          if ((decision === 'save') !== (item.authFlow === 'registration')) continue;
          flowButton(entry, label, { type: 'flow-decide', context: item.context, groupHandle: item.groupHandle,
            decision, outcome: 'outcome-unknown' }, disabled || state.locked);
        }
      }
      flowButton(entry, 'Discard', { type: 'flow-decide', context: item.context, groupHandle: item.groupHandle,
        decision: 'discard', outcome: 'outcome-unknown' }, disabled || state.locked);
      pending.append(entry);
    }
  } catch { status.textContent = explain('missing-permission'); toggle.disabled = true; }
}
async function action(run: () => Promise<void>, refreshAfter = false): Promise<void> {
  if (busy) return;
  busy = true;
  for (const button of document.querySelectorAll('button')) button.disabled = true;
  try { await run(); } catch { status.textContent = explain('native-unavailable'); }
  finally {
    busy = false; refresh.disabled = false;
    if (refreshAfter) {
      const message = status.textContent;
      await load();
      status.textContent = message;
    } else {
      toggle.disabled = !current?.status.available || current.status.locked;
      for (const button of document.querySelectorAll<HTMLButtonElement>('details button')) button.disabled = false;
    }
  }
}
document.getElementById('manual-preview')!.addEventListener('click', () => { void action(async () => {
  manualSelection = null; manualConfirm.hidden = true;
  const frame = current?.frames.find((item) => item.context.frameId === Number(manualFrame.value));
  if (!frame) { manualDetail.textContent = 'Select a field in a supported page first.'; return; }
  const preview = await chrome.runtime.sendMessage({ version: EXTENSION_VERSION, type: 'manual-preview', context: frame.context,
    role: manualRole.value, overwrite: manualOverwrite.checked ? 'explicitly-approved' : 'empty-only' }) as ManualPreview;
  if (!preview.selectionId) { manualDetail.textContent = 'The selected field does not match that role, or has changed.'; return; }
  manualSelection = preview;
  manualDetail.textContent = `${preview.role} in ${preview.frameOrigin}, inside ${preview.topOrigin}. ${preview.overwrite === 'empty-only' ? 'Existing values will be kept.' : 'The existing value will be replaced after host approval.'}`;
  manualConfirm.hidden = false;
}); });
for (const control of [manualFrame, manualRole, manualOverwrite]) control.addEventListener('change', () => {
  manualSelection = null; manualConfirm.hidden = true; manualDetail.textContent = '';
});
manualConfirm.addEventListener('click', () => { void action(async () => {
  const selected = manualSelection; manualSelection = null; manualConfirm.hidden = true;
  if (!selected) return;
  const result = parseOutcome(await chrome.runtime.sendMessage({ version: EXTENSION_VERSION, type: 'manual-confirm', selectionId: selected.selectionId }));
  manualDetail.textContent = explain(result.status === 'filled' || result.status === 'partial' ? result.status : result.reason);
}); });
installMappingUI(document.getElementById('mappings')!, (body) => chrome.runtime.sendMessage({ version: EXTENSION_VERSION, ...body }));
toggle.addEventListener('click', () => { void action(async () => { await chrome.runtime.sendMessage({ version: EXTENSION_VERSION, type: 'lock' }); busy = false; await load(); }); });
refresh.addEventListener('click', () => { void load(); });
void load();
