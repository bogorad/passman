import assert from 'node:assert/strict';
import test from 'node:test';
import { EXTENSION_VERSION, assertFillable, assertListed, manualSource, parseManualConfirm, parseManualPreview } from './protocol.js';

const preview = (role: string, overwrite = 'empty-only') => ({ version: EXTENSION_VERSION, type: 'manual-preview', context: {}, role, overwrite });

test('manual preview accepts username, email and saved password only', () => {
  assert.equal(parseManualPreview(preview('username')).source, 'username');
  assert.equal(parseManualPreview(preview('email-identifier')).source, 'username');
  assert.equal(parseManualPreview(preview('current-password', 'explicitly-approved')).source, 'saved-password');
});

test('manual preview refuses otp and unsupported roles', () => {
  for (const role of ['otp', 'new-password', 'confirm-new-password', 'search', '']) {
    assert.throws(() => parseManualPreview(preview(role)), TypeError, role);
  }
  assert.throws(() => manualSource('otp'), /unsupported-role/);
  assert.throws(() => parseManualPreview(preview('username', 'always')), /invalid-overwrite/);
});

test('manual confirm needs an item ID', () => {
  assert.throws(() => parseManualConfirm({ version: EXTENSION_VERSION, type: 'manual-confirm', selectionId: 'selection-1' }), TypeError);
  assert.throws(() => parseManualConfirm({ version: EXTENSION_VERSION, type: 'manual-confirm', selectionId: 'selection-1', itemId: '' }), TypeError);
  assert.deepEqual(parseManualConfirm({ version: EXTENSION_VERSION, type: 'manual-confirm', selectionId: 'selection-1', itemId: 'id-1' }),
    { selectionId: 'selection-1', itemId: 'id-1' });
});

test('an item outside the fresh list is item-not-found', () => {
  const listed = { items: [{ id: 'id-1', name: 'Work' }] };
  assert.doesNotThrow(() => assertListed(listed, 'id-1'));
  assert.throws(() => assertListed(listed, 'id-9'), /item-not-found/);
  assert.throws(() => assertListed({ items: [] }, 'id-1'), /item-not-found/);
  assert.throws(() => assertListed({ code: 'vault-locked' }, 'id-1'), /vault-locked/);
});

test('activate refuses generate and change password and accepts the rest', () => {
  assert.throws(() => assertFillable('generate-new-password'), /unsupported-operation/);
  assert.throws(() => assertFillable('change-password'), /unsupported-operation/);
  for (const operation of ['manual-single-field', 'login', 'identifier']) assert.doesNotThrow(() => assertFillable(operation));
});
