import { parseRuleDefinition, type RuleDefinition, type StoredMapping } from '../rules/index.js';

/** Install only in the browser-owned popup. The worker checks its sender again
 * and validates all persisted data. The page never receives these controls. */
export function installMappingUI(container: HTMLElement, request: (body: Record<string, unknown>) => Promise<unknown>): void {
  const document = container.ownerDocument;
  const list = document.createElement('div');
  const reload = document.createElement('button');
  reload.type = 'button'; reload.textContent = 'Refresh mappings';
  const label = document.createElement('label');
  const input = document.createElement('textarea');
  input.id = 'reviewed-mapping'; input.rows = 4; input.maxLength = 12_000; input.spellcheck = false;
  label.htmlFor = input.id; label.textContent = 'Reviewed compatibility rule';
  const previewButton = document.createElement('button');
  previewButton.type = 'button'; previewButton.textContent = 'Preview mapping';
  const preview = document.createElement('pre');
  const save = document.createElement('button');
  save.type = 'button'; save.textContent = 'Confirm and save mapping'; save.hidden = true;
  const status = document.createElement('p');
  status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
  const details = document.createElement('details');
  const summary = document.createElement('summary'); summary.textContent = 'Import a reviewed rule';
  const help = document.createElement('p');
  help.textContent = 'Paste a reviewed mapping definition. Do not enter a password or other account data.';
  details.append(summary, help, label, input, previewButton, preview, save);
  container.replaceChildren(reload, list, details, status);
  let selected: RuleDefinition | null = null;
  let busy = false;

  function describe(definition: RuleDefinition): string {
    return [definition.id, `Page: ${definition.rule.exactOrigin}`,
      `Frame: ${definition.rule.frameOrigin ?? definition.rule.exactOrigin}`,
      `Path: ${definition.rule.pathPrefix ?? '/'}`, `Role: ${definition.rule.expectedRole}`,
      `Field: ${definition.selector}`, `Owner: ${definition.ownerSelector ?? 'No native form'}`,
      `Shadow hosts: ${definition.rule.shadowHostChain?.join(' → ') ?? 'None'}`,
      `Review expires: ${new Date(definition.rule.expiresAt!).toISOString()}`,
      definition.rule.explanation, 'This mapping does not grant access to an account.'].join('\n');
  }

  async function act(work: () => Promise<void>): Promise<void> {
    if (busy) return;
    busy = true;
    const prior = new Map(Array.from(container.querySelectorAll('button'), (button) => [button, button.disabled] as const));
    for (const button of prior.keys()) button.disabled = true;
    try { await work(); }
    catch { status.textContent = 'The mapping action failed. Review the rule and try again.'; }
    finally { busy = false; for (const [button, disabled] of prior) button.disabled = disabled; }
  }

  function requireSuccess(value: unknown): void {
    if (typeof value !== 'object' || value === null || !('ok' in value) || value.ok !== true) throw new Error('mapping action refused');
  }

  async function load(): Promise<void> {
    const response = await request({ type: 'mappings-inspect' });
    if (typeof response !== 'object' || response === null || !('mappings' in response) || !Array.isArray(response.mappings) || response.mappings.length > 100) throw new Error('invalid mapping list');
    const mappings = response.mappings.map((entry: StoredMapping) => parseRuleDefinition(entry.definition));
    list.replaceChildren();
    if (!mappings.length) { const empty = document.createElement('p'); empty.textContent = 'No saved mappings in this browser context.'; list.append(empty); }
    for (const definition of mappings) {
      const entry = document.createElement('details');
      const title = document.createElement('summary'); title.textContent = `${definition.id}${definition.enabled ? '' : ' (disabled)'}`;
      const description = document.createElement('pre'); description.textContent = describe(definition);
      const disable = document.createElement('button'); disable.type = 'button'; disable.textContent = 'Disable'; disable.disabled = !definition.enabled;
      disable.addEventListener('click', () => { void act(async () => {
        requireSuccess(await request({ type: 'mapping-disable', id: definition.id }));
        await load(); status.textContent = 'Mapping disabled.';
      }); });
      const remove = document.createElement('button'); remove.type = 'button'; remove.textContent = 'Delete';
      remove.addEventListener('click', () => { void act(async () => {
        requireSuccess(await request({ type: 'mapping-delete', id: definition.id }));
        await load(); status.textContent = 'Mapping deleted.';
      }); });
      entry.append(title, description, disable, remove); list.append(entry);
    }
  }

  input.addEventListener('input', () => { selected = null; save.hidden = true; preview.textContent = ''; });
  previewButton.addEventListener('click', () => {
    selected = null; save.hidden = true;
    try {
      selected = parseRuleDefinition(JSON.parse(input.value) as unknown);
      preview.textContent = describe(selected); save.hidden = false;
      status.textContent = 'Review the scope above, then confirm to save.';
    } catch { preview.textContent = ''; status.textContent = 'This mapping is invalid. No mapping was saved.'; }
  });
  save.addEventListener('click', () => { void act(async () => {
    if (!selected) throw new Error('preview required');
    const definition = selected; selected = null; save.hidden = true;
    requireSuccess(await request({ type: 'mapping-save', definition }));
    input.value = ''; preview.textContent = ''; await load(); status.textContent = 'Mapping saved.';
  }); });
  reload.addEventListener('click', () => { void act(load); });
  void act(load);
}
