// Self-test for the CDP test facade. It proves the matchers fail when they
// must: subsetMatch arrays have equal length, strict locators reject multiple
// matches, negated value/text/attribute assertions fail on a missing element,
// and role queries use accessible names while excluding hidden elements.
import { chromium, expect, test } from './harness.js';
import type { Browser, Page } from './harness.js';

const HTML = `
<button class="dup">Dup</button>
<button class="dup">Dup</button>
<button id="solo">Solo</button>
<input id="labelled" aria-label="Wrong Aria" aria-labelledby="lbl">
<span id="lbl">Right Label</span>
<label for="byLabel">Field Label</label><input id="byLabel">
<input id="ph" placeholder="Placeholder X">
<input id="go" type="submit" value="Go Value">
<input id="hiddenInput" hidden value="hidden">
<button id="hiddenBtn" style="display:none">Hidden Button</button>
<div class="box" id="box1">needle <button class="go-in-box">A</button></div>
<div class="box" id="box2"><button class="go-in-box">B</button></div>`;

let browser: Browser;

async function newPage(): Promise<Page> {
  const page = await browser.newPage();
  await page.evaluate((html) => { document.body.innerHTML = html; }, HTML);
  return page;
}

async function rejects(promise: Promise<unknown>): Promise<void> {
  let threw = false;
  try { await promise; } catch { threw = true; }
  expect(threw).toBe(true);
}

test.beforeAll(async () => { browser = await chromium.launch({ headless: true }); });
test.afterAll(async () => { await browser.close(); });

test('facade: toMatchObject requires equal-length arrays', () => {
  expect({ flags: ['search'] }).toMatchObject({ flags: ['search'] });
  let threw = false;
  try { expect({ flags: ['search', 'extra'] }).toMatchObject({ flags: ['search'] }); } catch { threw = true; }
  expect(threw).toBe(true);
});

test('facade: a strict locator rejects more than one match', async () => {
  const page = await newPage();
  try {
    await expect(page.locator('.dup')).toHaveCount(2);
    await rejects(page.locator('.dup').click());
    await rejects(expect(page.locator('.dup')).toBeVisible({ timeout: 300 }));
    await expect(page.locator('.dup').first()).toBeVisible();
  } finally { await page.close(); }
});

test('facade: negated value/text/attribute assertions fail on a missing element', async () => {
  const page = await newPage();
  try {
    await rejects(expect(page.locator('#nope')).not.toHaveValue('x', { timeout: 300 }));
    await rejects(expect(page.locator('#nope')).not.toHaveText('x', { timeout: 300 }));
    await rejects(expect(page.locator('#nope')).not.toHaveAttribute('disabled', { timeout: 300 }));
    await expect(page.locator('#nope')).toHaveCount(0);
    await expect(page.locator('#nope')).not.toBeVisible();
  } finally { await page.close(); }
});

test('facade: role queries use accessible names and exclude hidden elements', async () => {
  const page = await newPage();
  try {
    await expect(page.getByRole('button', { name: 'Hidden Button' })).toHaveCount(0);
    await expect(page.getByRole('textbox', { name: 'Right Label', exact: true })).toHaveCount(1);
    await expect(page.getByRole('textbox', { name: 'Field Label', exact: true })).toHaveCount(1);
    await expect(page.getByRole('textbox', { name: 'Placeholder X', exact: true })).toHaveCount(1);
    await expect(page.getByRole('button', { name: 'Go Value', exact: true })).toHaveCount(1);
    await expect(page.getByRole('button', { name: 'solo' })).toHaveCount(1);
    await expect(page.getByRole('button', { name: 'solo', exact: true })).toHaveCount(0);
  } finally { await page.close(); }
});

test('facade: a chained locator drops the parent hasText and index', async () => {
  const page = await newPage();
  try {
    await expect(page.locator('.box', { hasText: 'needle' }).locator('.go-in-box')).toHaveCount(2);
    await expect(page.locator('.box').first().locator('.go-in-box')).toHaveCount(2);
  } finally { await page.close(); }
});
