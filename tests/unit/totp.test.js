import { test } from 'node:test';
import assert from 'node:assert/strict';
import config from '../../src/config/index.js';
import { codeForStep, currentStep, decryptSecret, encryptSecret, generateSecret, matchingStep } from '../../src/modules/admin/totp.js';

config.env.adminSecretKey = 'unit-test-admin-secret-key-0123456789';

test('codes match the published RFC 6238 examples', () => {
  const secret = Buffer.from('12345678901234567890');
  // The RFC lists 8 digits; authenticator apps use the last 6.
  assert.equal(codeForStep(secret, Math.floor(59 / 30)), '287082');
  assert.equal(codeForStep(secret, Math.floor(1111111109 / 30)), '081804');
  assert.equal(codeForStep(secret, Math.floor(20000000000 / 30)), '353130');
});

test('a code is accepted 30 seconds either side, and no further', () => {
  const { secret } = generateSecret();
  const now = currentStep();
  assert.equal(matchingStep(secret, codeForStep(secret, now - 1)), now - 1);
  assert.equal(matchingStep(secret, codeForStep(secret, now - 5)), null);
});

test('the stored secret is encrypted, and only opens with the same key', () => {
  const { secret } = generateSecret();
  const stored = encryptSecret(secret);
  assert.ok(!Buffer.from(stored, 'base64').includes(secret));
  assert.deepEqual(decryptSecret(stored), secret);

  const key = config.env.adminSecretKey;
  config.env.adminSecretKey = 'a-different-admin-secret-key-0123456789';
  assert.throws(() => decryptSecret(stored));
  config.env.adminSecretKey = key;
});
