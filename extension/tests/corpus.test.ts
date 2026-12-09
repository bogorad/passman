import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { corpus, executableVariants, implementationOwners, initialExpectations, variantState } from './corpus.js';
import { fixturePage, metamorphicMutations } from './fixtures.js';

test('manifest preserves every one of the report matrix IDs, exactly once', async () => {
  const report = await readFile(path.resolve('../research/open-source-password-manager-extension-research.input.md'), 'utf8');
  const reportIds = [...report.matchAll(/^\| ([FGSDVAP]\d{2}) \|/gm)].map((match) => match[1]);
  assert.equal(reportIds.length, 88, 'Report matrix must contain 88 named rows');
  assert.deepEqual(corpus.map((row) => row.id), reportIds);
  assert.equal(new Set(corpus.map((row) => row.id)).size, 88);
});

test('each requirement has one acceptance owner, explicit variants, and forbidden outcome', () => {
  for (const row of corpus) {
    for (const owner of [row.acceptanceOwner, ...row.supportingOwners]) {
      assert.ok(implementationOwners.includes(owner), `${row.id}: unknown owner ${owner}`);
    }
    assert.ok(!row.supportingOwners.includes(row.acceptanceOwner));
    assert.ok(row.requiredOutcome.trim().length > 0, row.id);
    assert.ok(row.forbiddenOutcome.trim().length > 0, row.id);
    assert.ok(row.variants.length > 0, row.id);
    assert.equal(new Set(row.variants).size, row.variants.length, row.id);
    for (const variant of row.variants) assert.match(variant, /^[a-z0-9]+(?:-[a-z0-9]+)*$/);
  }
});

test('every declared variant has a complete synthetic page and an explicit driver sequence', () => {
  for (const row of corpus) {
    for (const variant of row.variants) {
      const fixture = fixturePage(row.id, variant);
      assert.ok(fixture.html.startsWith('<!doctype html>'), `${row.id}/${variant}`);
      assert.ok(fixture.html.endsWith('</html>'), `${row.id}/${variant}`);
      assert.ok(fixture.driverSteps.length >= 2, `${row.id}/${variant}`);
      assert.equal(fixture.id, row.id);
      assert.equal(fixture.variant, variant);
    }
  }
  assert.throws(() => fixturePage('F01', 'undeclared'), /Unknown fixture/);
});

test('executable coverage is separate from fixture availability and passed evidence', () => {
  const keys = new Set(corpus.flatMap((row) => row.variants.map((variant) => `${row.id}/${variant}`)));
  for (const key of executableVariants) assert.ok(keys.has(key), key);
  for (const key of Object.keys(initialExpectations)) assert.ok(keys.has(key), key);
  for (const row of corpus) {
    for (const variant of row.variants) {
      assert.equal(variantState(row.id, variant), executableVariants.has(`${row.id}/${variant}`) ? 'executable' : 'planned');
    }
  }
  // Neither the manifest nor these structural checks record behavior as passed.
  assert.ok(!JSON.stringify(corpus).includes('"passed"'));
});

test('temporal and metamorphic fixtures specify actual mutations', () => {
  for (const [id, variant, mutation] of [
    ['G12', 'native-owner-change', 'move'], ['D04', 'late-root', 'attach'],
    ['D09', 'autocomplete-change', 'change'], ['V06', 'hidden-after-approval', 'hide'],
  ] as const) {
    assert.ok(fixturePage(id, variant).mutations.includes(mutation));
  }
  assert.ok(metamorphicMutations['insert-decoy-form'].includes('Newsletter'));
  assert.ok(metamorphicMutations['switch-current-to-new'].includes('new-password'));
});
