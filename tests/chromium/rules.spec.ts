import { test, expect, chromium, type Browser, type Page } from '@playwright/test';
import { build } from 'esbuild';
import { readFile } from 'node:fs/promises';
import { startFixtureServer } from '../fixture-server.js';

// Real-DOM proof of the production rule APIs. This is deliberately separate
// from installed extension UI/sender proof, which remains an acceptance gate.
let browser: Browser;
let server: Awaited<ReturnType<typeof startFixtureServer>>;
let fixtureScript: string;

test.beforeAll(async () => {
  const bundle = await build({
    bundle: true, write: false, platform: 'browser', format: 'iife', globalName: 'RulesFixture',
    stdin: { resolveDir: process.cwd(), loader: 'ts', contents: `
      import { collectDocument, assignFields } from './src/detector/index.ts';
      import { DocumentLifecycle } from './src/chrome/index.ts';
      import { createFiller } from './src/fill/index.ts';
      import { installMappingUI } from './src/extension/mapping-ui.ts';
      import { ManualSelectionSession, resolveRule, fieldFingerprint, applyRuleToAssessment } from './src/rules/index.ts';
      let groups = [];
      const lifecycle = new DocumentLifecycle({ document,
        onChange: snapshot => { groups = collectDocument(document, snapshot); },
        onInvalidate: () => { groups = []; } });
      lifecycle.start();
      function collect() { groups = collectDocument(document, lifecycle.flush()); return groups; }
      function observed(element) { const handle = lifecycle.snapshot().handleFor(element); return collect().flatMap(g => g.fields).find(f => f.handle === handle); }
      function identity() { return { documentId:'fixture', registeredNonce:'fixture-nonce', navigationEpoch:1, topOrigin:location.origin, frameOrigin:location.origin, privateContext:false }; }
      function context() { return { document, identity:identity(), pathname:location.pathname, now:100,
        observe:observed, group:field => collect().find(g => g.groupHandle === field.groupHandle), shadowRoot:host => host.shadowRoot }; }
      export function inspect() { return collect().map(group => ({ ...group,
        fields:group.fields.map(field => ({...field,id:lifecycle.resolve(field.handle)?.id})),
        assignment:assignFields(group,'login') })); }
      export function resolve(selector, mode='normal') {
        const base = document.querySelector('input[type=password]');
        const field = observed(base);
        const definition = { id:'fixture', rule:{version:1,exactOrigin:location.origin,fieldFingerprint:fieldFingerprint(field),expectedRole:'current-password',uniqueMatch:true,explanation:'Synthetic fixture mapping',expiresAt:1000},
          selector,ownerSelector:'#login',expectedFlow:null,fixtures:{positive:'rules/single',negative:'P08/duplicate'},reviewedAt:1,enabled:mode!=='disabled' };
        if(mode==='wrong-fingerprint') definition.rule.fieldFingerprint = 'changed';
        if(mode==='different-origin') definition.rule.exactOrigin = 'https://unapproved.test';
        if(mode==='wrong-owner') definition.ownerSelector = '#other';
        const result = resolveRule(definition,context());
        return result.state==='targeted' ? { state:result.state, id:result.element.id,
          role:applyRuleToAssessment(collect().find(g=>g.groupHandle===result.field.groupHandle),definition,context()).fields.find(f=>f.handle===result.field.handle).semanticRole }
          : result;
      }
      export function manual(id,mutation='none') {
        const element=document.getElementById(id), initial=observed(element);
        const sessions=new ManualSelectionSession();
        const source=initial.semanticRole==='current-password'?'saved-password':'username';
        const preview=sessions.prepare({document:identity(),field:initial,role:initial.semanticRole,source,overwrite:'empty-only',now:100});
        if(mutation==='replace') element.replaceWith(element.cloneNode(true));
        if(mutation==='edit') element.value='synthetic-person-edit';
        if(mutation==='role') element.autocomplete='new-password';
        if(mutation==='hide') element.hidden=true;
        if(mutation==='cancel') sessions.cancel(preview.selectionId);
        const current=observed(document.getElementById(id));
        try {
          const plan=sessions.confirm(preview.selectionId,{document:identity(),field:current,now:101},{operationId:'fixture-operation',planDigest:'fixture-digest'});
          return {status:'prepared',preview,plan,ids:plan.assignments.map(a=>lifecycle.resolve(a.handle)?.id)};
        } catch(error) { return {status:'cancelled',reason:error.message}; }
      }
      export function shadowRule(mutation='none') {
        document.body.innerHTML='<div id="mapped-host"></div>';
        const host=document.getElementById('mapped-host');
        host.attachShadow({mode:'open'}).innerHTML='<form id="login"><label>Password<input id="password" type="password" autocomplete="current-password"></label></form>';
        lifecycle.retry();
        const field=observed(host.shadowRoot.querySelector('input'));
        const rule={id:'shadow-rule',rule:{version:1,exactOrigin:location.origin,shadowHostChain:['#mapped-host'],fieldFingerprint:fieldFingerprint(field),expectedRole:'current-password',uniqueMatch:true,explanation:'Synthetic shadow mapping',expiresAt:1000},selector:'#password',ownerSelector:'#login',expectedFlow:null,fixtures:{positive:'rules/shadow-single',negative:'rules/shadow-duplicate'},reviewedAt:1,enabled:true};
        if(mutation==='duplicate-host'){const second=document.createElement('div');second.id='mapped-host';document.body.append(second);}
        if(mutation==='duplicate-field')host.shadowRoot.querySelector('form').append(host.shadowRoot.querySelector('input').cloneNode(true));
        if(mutation==='replace-role')host.shadowRoot.querySelector('input').autocomplete='new-password';
        const result=resolveRule(rule,context());
        return result.state==='targeted'?{state:result.state,id:result.element.id}:result;
      }
      export function manualFill(mutation='none') {
        document.body.innerHTML='<form><h2>Sign in</h2><label>Access<input id="opaque" type="text"></label><input id="unselected" type="text"><input type="submit" value="Sign in"></form>';
        lifecycle.retry();
        const element=document.getElementById('opaque'), raw=observed(element), sessions=new ManualSelectionSession();
        const preview=sessions.prepare({document:identity(),field:raw,role:'current-password',source:'saved-password',overwrite:'empty-only',now:100});
        const plan=sessions.confirm(preview.selectionId,{document:identity(),field:raw,now:101},{operationId:'manual-operation',planDigest:'manual-digest'});
        const binding={...identity(),tabId:1,frameId:0};
        const filler=createFiller({currentContext:()=>binding,now:()=>102,isGrantActive:()=>true,
          resolve:handle=>{const group=collect().find(group=>group.fields.some(field=>field.handle===handle));
            if(!group)return null;
            const projected=sessions.projectGroup(plan,identity(),group,102, mapped=>collectDocument(document,{...lifecycle.flush(),mapField:field=>field.handle===mapped.handle?mapped:field}).find(item=>item.groupHandle===group.groupHandle)),target=lifecycle.resolve(handle);
            return projected&&target?{element:target,observation:projected.fields[0],group:projected}:null;}});
        const prepared=filler.prepare(plan);
        if(prepared.status!=='prepared'){filler.destroy();return prepared;}
        if(mutation==='replace')element.replaceWith(element.cloneNode(true));
        if(mutation==='flow')document.querySelector('h2').textContent='Create account';
        if(mutation==='property-flow')document.querySelector('input[type=submit]').value='Create account';
        const result=filler.commit(prepared.prepared,{operationId:plan.operationId,planDigest:plan.planDigest,binding:{...binding,groupHandle:plan.groupHandle,revision:plan.revision},itemId:'synthetic',expiresAt:1000,state:'reserved'}, {[raw.handle]:'synthetic-manual-password'});
        filler.destroy();sessions.clear();return {...result,selected:document.getElementById('opaque').value,unselected:document.getElementById('unselected').value};
      }
      export function unavailableRule() {
        const field=observed(document.getElementById('password'));
        const definition={id:'missing-root',rule:{version:1,exactOrigin:location.origin,shadowHostChain:['#host-without-root'],fieldFingerprint:fieldFingerprint(field),expectedRole:'current-password',uniqueMatch:true,explanation:'Missing root fixture',expiresAt:1000},selector:'#password',ownerSelector:'#login',expectedFlow:null,fixtures:{positive:'rules/known-root',negative:'rules/missing-root'},reviewedAt:1,enabled:true};
        const host=document.createElement('div');host.id='host-without-root';document.body.append(host);
        const group=collect().find(group=>group.fields.some(field=>lifecycle.resolve(field.handle)?.id==='password'));
        const applied=applyRuleToAssessment(group,definition,context());
        return {state:applied.ruleState,assignments:assignFields(applied,'login').assignments};
      }
      export function ruleRescue(mode='login') {
        document.body.innerHTML='<form id="login"><h2>Sign in</h2><input id="user" autocomplete="username"><label>Access<input id="opaque" type="text"></label><button type="submit">Sign in</button></form>';
        if(mode==='registration')document.querySelector('button').textContent='Create account';
        lifecycle.retry();
        const field=observed(document.getElementById('opaque'));
        const definition={id:'opaque-rule',rule:{version:1,exactOrigin:location.origin,fieldFingerprint:fieldFingerprint(field),expectedRole:'current-password',uniqueMatch:true,explanation:'Opaque fixture field',expiresAt:1000},selector:'#opaque',ownerSelector:'#login',expectedFlow:null,fixtures:{positive:'rules/opaque-login',negative:'rules/opaque-registration'},reviewedAt:1,enabled:true};
        const original=collect()[0],projected=applyRuleToAssessment(original,definition,context());
        const mapped=collectDocument(document,{...lifecycle.flush(),mapField:field=>projected.fields.find(item=>item.handle===field.handle)||field})[0];
        return {originalRole:field.semanticRole,flow:mapped.selectedFlow,blockers:mapped.blockers,assignment:assignFields({...mapped,ruleState:projected.ruleState},'login')};
      }
      export function mappingEditor() {
        const container=document.createElement('div');container.id='mapping-editor';document.body.append(container);
        installMappingUI(container,async body=>body.type==='mappings-inspect'?{mappings:[]}:{ok:true});
      }
    ` },
  });
  fixtureScript = bundle.outputFiles[0]!.text;
  server = await startFixtureServer();
  try {
    const executablePath = process.env.PASSSMAN_CHROMIUM_EXECUTABLE;
    browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : { channel: 'chromium' }) });
  } catch (error) { await server.close(); throw error; }
});

test.afterAll(async () => { try { await browser?.close(); } finally { await server?.close(); } });

async function fixture(id: string, variant: string): Promise<Page> {
  const page = await browser.newPage();
  await page.goto(`${server.origin}/?id=${id}&variant=${variant}`);
  await page.addScriptTag({ content: fixtureScript });
  return page;
}

// This test-only API lives in the synthetic page's realm and never receives
// credentials. The production extension does not expose these methods.
declare global {
  interface Window {
    RulesFixture: {
      inspect(): { fields: { id: string; semanticRole: string }[]; assignment: { assignments: unknown[]; reason: string | null }; selectedFlow: string }[];
      resolve(selector: string, mode?: string): { state: string; reason?: string; id?: string; role?: string };
      manual(id: string, mutation?: string): { status: string; reason?: string; ids?: string[]; plan?: { operation: string; assignments: unknown[] } };
      shadowRule(mutation?: string): { state: string; reason?: string; id?: string };
      manualFill(mutation?: string): { status: string; reason?: string; selected?: string; unselected?: string };
      unavailableRule(): { state: string; assignments: unknown[] };
      ruleRescue(mode?: string): { originalRole: string | null; flow: string; blockers: string[]; assignment: { assignments: unknown[]; reason: string | null } };
      mappingEditor(): void;
    };
  }
}

for (const variant of ['spanish', 'mixed-language'] as const) {
  test(`behavior: F15/${variant}`, async () => {
    const page = await fixture('F15', variant);
    try {
      const groups = await page.evaluate(() => window.RulesFixture.inspect());
      expect(groups).toHaveLength(1);
      expect(groups[0]!.fields.map(({ semanticRole }) => semanticRole)).toEqual(['username', 'current-password']);
      expect(groups[0]!.assignment.assignments).toHaveLength(2);
    } finally { await page.close(); }
  });
}

test('behavior: F15/negative-near-match', async () => {
  const page = await fixture('F15', 'negative-near-match');
  try {
    const groups = await page.evaluate(() => window.RulesFixture.inspect());
    expect(groups.flatMap((group) => group.assignment.assignments)).toEqual([]);
    expect(groups.flatMap((group) => group.fields).every((field) => field.semanticRole !== 'current-password')).toBe(true);
  } finally { await page.close(); }
});

test('behavior: P08/duplicate-rule-target', async () => {
  const page = await fixture('P08', 'duplicate-rule-target');
  try {
    expect(await page.evaluate(() => window.RulesFixture.resolve('.mapped-field'))).toEqual({ state: 'blocked', reason: 'rule-target-not-unique' });
    await expect(page.locator('#first')).toHaveValue('');
    await expect(page.locator('#second')).toHaveValue('');
  } finally { await page.close(); }
});

test('behavior: G10/ambiguous-identifiers', async () => {
  const page = await fixture('G10', 'ambiguous-identifiers');
  try {
    const groups = await page.evaluate(() => window.RulesFixture.inspect());
    expect(groups.flatMap((group) => group.assignment.assignments)).toEqual([]);
    expect(groups.some((group) => group.assignment.reason !== null)).toBe(true);
  } finally { await page.close(); }
});

test('behavior: G10/explicit-identifier', async () => {
  const page = await fixture('G10', 'explicit-identifier');
  try {
    const result = await page.evaluate(() => window.RulesFixture.manual('alternate'));
    expect(result.status).toBe('prepared');
    expect(result.ids).toEqual(['alternate']);
    expect(result.plan?.operation).toBe('manual-single-field');
    await expect(page.locator('#user')).toHaveValue('');
  } finally { await page.close(); }
});

test('rules browser: exact target, invalid selectors, disabled rules and changed fingerprint', async () => {
  const page = await fixture('F01', 'labeled');
  try {
    expect(await page.evaluate(() => window.RulesFixture.resolve('#password'))).toEqual({ state: 'targeted', id: 'password', role: 'current-password' });
    for (const selector of ['[', '#absent']) expect((await page.evaluate((value) => window.RulesFixture.resolve(value), selector)).state).toBe('blocked');
    for (const mode of ['disabled', 'wrong-fingerprint', 'wrong-owner']) expect((await page.evaluate((value) => window.RulesFixture.resolve('#password', value), mode)).state).toBe('blocked');
    expect((await page.evaluate(() => window.RulesFixture.resolve('#password', 'different-origin'))).state).toBe('heuristic');
  } finally { await page.close(); }
});

for (const mutation of ['replace', 'edit', 'role', 'hide', 'cancel']) {
  test(`rules browser: manual ${mutation} cancels`, async () => {
    const page = await fixture('F01', 'labeled');
    try {
      expect((await page.evaluate((value) => window.RulesFixture.manual('password', value), mutation)).status).toBe('cancelled');
    } finally { await page.close(); }
  });
}

test('rules browser: shadow chain uniqueness and role changes', async () => {
  for (const mutation of ['none', 'duplicate-host', 'duplicate-field', 'replace-role']) {
    const page = await fixture('F01', 'labeled');
    try {
      const result = await page.evaluate((value) => window.RulesFixture.shadowRule(value), mutation);
      expect(result.state).toBe(mutation === 'none' ? 'targeted' : 'blocked');
    } finally { await page.close(); }
  }
});

test('rules browser: confirmed unknown field fills once and replacement cancels', async () => {
  for (const mutation of ['none', 'replace', 'flow', 'property-flow']) {
    const page = await fixture('F01', 'labeled');
    try {
      const result = await page.evaluate((value) => window.RulesFixture.manualFill(value), mutation);
      expect(result.status).toBe(mutation === 'none' ? 'filled' : 'cancelled');
      expect(result.selected).toBe(mutation === 'none' ? 'synthetic-manual-password' : '');
      expect(result.unselected).toBe('');
    } finally { await page.close(); }
  }
});

test('rules browser: required unavailable root prevents heuristic assignments', async () => {
  const page = await fixture('F01', 'labeled');
  try {
    expect(await page.evaluate(() => window.RulesFixture.unavailableRule())).toEqual({ state: 'unavailable', assignments: [] });
  } finally { await page.close(); }
});

test('rules browser: mapped unknown role reclassifies while registration still blocks', async () => {
  for (const mode of ['login', 'registration']) {
    const page = await fixture('F01', 'labeled');
    try {
      const result = await page.evaluate((value) => window.RulesFixture.ruleRescue(value), mode);
      expect(result.originalRole).toBe(null);
      expect(result.flow).toBe(mode === 'login' ? 'login' : 'ambiguous');
      expect(result.assignment.assignments).toHaveLength(mode === 'login' ? 2 : 0);
      if (mode === 'registration') expect(result.blockers).toContain('contradictory-flow');
    } finally { await page.close(); }
  }
});

test('rules browser: mapping editor requires preview and renders text safely', async () => {
  const page = await fixture('F01', 'labeled');
  try {
    // The editor lives in the popup. Fixture form styles force all buttons to
    // display:block, overriding HTML hidden; use its actual package CSS here.
    await page.evaluate(() => document.querySelectorAll('style').forEach((style) => style.remove()));
    await page.addStyleTag({ content: await readFile('packaging/popup.css', 'utf8') });
    await page.evaluate(() => window.RulesFixture.mappingEditor());
    await expect(page.getByText('No saved mappings in this browser context.')).toBeVisible();
    await page.getByText('Import a reviewed rule').click();
    await page.locator('#reviewed-mapping').fill('{"value":"must-not-be-stored"}');
    await page.getByRole('button', { name: 'Preview mapping', exact: true }).click();
    await expect(page.getByText('This mapping is invalid. No mapping was saved.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Confirm and save mapping', exact: true })).toBeHidden();
    await page.locator('#reviewed-mapping').fill(JSON.stringify({ id: 'fixture-rule', rule: { version: 1, exactOrigin: server.origin, fieldFingerprint: 'synthetic', expectedRole: 'current-password', uniqueMatch: true, explanation: '<img src=x onerror=alert(1)>', expiresAt: 100_000 }, selector: '#password', ownerSelector: '#login', expectedFlow: 'login', fixtures: { positive: 'P08/single', negative: 'P08/duplicate' }, reviewedAt: 1, enabled: true }));
    await page.getByRole('button', { name: 'Preview mapping', exact: true }).click();
    await expect(page.locator('#mapping-editor pre')).toContainText('<img src=x onerror=alert(1)>');
    await expect(page.locator('#mapping-editor img')).toHaveCount(0);
    await page.locator('#reviewed-mapping').press('End');
    await page.locator('#reviewed-mapping').press('Space');
    await expect(page.getByRole('button', { name: 'Confirm and save mapping', exact: true })).toBeHidden();
  } finally { await page.close(); }
});
