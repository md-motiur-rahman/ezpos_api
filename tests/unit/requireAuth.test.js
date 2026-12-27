import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { requireAuth } from '../../src/middleware/requireAuth.js';
import { signAccessToken } from '../../src/utils/jwt.js';

test('requireAuth attaches req.user for a valid Bearer token', async () => {
  const id = crypto.randomUUID();
  const token = signAccessToken({ id, email: 'a@example.com' });
  const req = { headers: { authorization: `Bearer ${token}` } };
  let calledWithError;

  await requireAuth(req, {}, (err) => {
    calledWithError = err;
  });

  assert.equal(calledWithError, undefined);
  assert.equal(req.user.id, id);
});

test('requireAuth rejects a missing Authorization header', async () => {
  const req = { headers: {} };
  let calledWithError;

  await requireAuth(req, {}, (err) => {
    calledWithError = err;
  });

  assert.equal(calledWithError.statusCode, 401);
});

test('requireAuth rejects a malformed token', async () => {
  const req = { headers: { authorization: 'Bearer not-a-real-token' } };
  let calledWithError;

  await requireAuth(req, {}, (err) => {
    calledWithError = err;
  });

  assert.equal(calledWithError.statusCode, 401);
});