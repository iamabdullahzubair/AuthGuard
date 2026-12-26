import test from 'node:test';
import assert from 'node:assert/strict';
import { resolvePushVerificationMode } from '../src/modules/endUsers/pushVerificationPolicy.js';

test('uses tenant default when no override is requested', () => {
  assert.deepEqual(
    resolvePushVerificationMode({ tenantMode: 'number_choice', allowDowngrade: false }),
    { allowed: true, mode: 'number_choice', overridden: false, tenantMode: 'number_choice' }
  );
  assert.deepEqual(
    resolvePushVerificationMode({ tenantMode: 'number_entry', allowDowngrade: false }),
    { allowed: true, mode: 'number_entry', overridden: false, tenantMode: 'number_entry' }
  );
});

test('always allows upgrading from number_choice to number_entry', () => {
  assert.deepEqual(
    resolvePushVerificationMode({
      tenantMode: 'number_choice',
      allowDowngrade: false,
      requestedMode: 'number_entry',
    }),
    { allowed: true, mode: 'number_entry', overridden: true, tenantMode: 'number_choice' }
  );
});

test('blocks downgrading from number_entry to number_choice unless tenant allows it', () => {
  assert.deepEqual(
    resolvePushVerificationMode({
      tenantMode: 'number_entry',
      allowDowngrade: false,
      requestedMode: 'number_choice',
    }),
    { allowed: false, mode: 'number_entry', overridden: true, tenantMode: 'number_entry' }
  );
  assert.deepEqual(
    resolvePushVerificationMode({
      tenantMode: 'number_entry',
      allowDowngrade: true,
      requestedMode: 'number_choice',
    }),
    { allowed: true, mode: 'number_choice', overridden: true, tenantMode: 'number_entry' }
  );
});

test('marks matching override as not overridden and rejects unknown modes', () => {
  assert.deepEqual(
    resolvePushVerificationMode({
      tenantMode: 'number_entry',
      allowDowngrade: false,
      requestedMode: 'number_entry',
    }),
    { allowed: true, mode: 'number_entry', overridden: false, tenantMode: 'number_entry' }
  );
  assert.throws(() => resolvePushVerificationMode({ tenantMode: 'unexpected' }), RangeError);
  assert.throws(() => resolvePushVerificationMode({ requestedMode: 'unexpected' }), RangeError);
});
