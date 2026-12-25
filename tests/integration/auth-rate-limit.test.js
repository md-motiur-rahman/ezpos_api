import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import request from 'supertest';
import app from '../../src/app.js';

const post = (path, body) => request(app).post(`/api/auth/${path}`).send(body);
const uniqueEmail = () => `limit-${crypto.randomUUID()}@example.com`;

test('repeated logins for one account are limited, without blocking other accounts', async () => {
  const email = uniqueEmail();
  for (let i = 0; i < 10; i++) {
    assert.equal((await post('login', { email, password: 'wrong' })).status, 401);
  }
  assert.equal((await post('login', { email: email.toUpperCase(), password: 'wrong' })).status, 429);
  assert.equal((await post('login', { email: uniqueEmail(), password: 'wrong' })).status, 401);
});

test('one inbox cannot be flooded with password reset emails', async () => {
  const email = uniqueEmail();
  for (let i = 0; i < 5; i++) {
    assert.equal((await post('forgot-password', { email })).status, 200);
  }
  assert.equal((await post('forgot-password', { email })).status, 429);
});

test('large bodies are refused everywhere except receipt scanning', async () => {
  const big = 'x'.repeat(2 * 1024 * 1024);
  assert.equal((await post('login', { email: uniqueEmail(), password: big })).status, 413);
  const scan = await request(app)
    .post(`/api/shops/${crypto.randomUUID()}/receipt-scan`)
    .send({ imageBase64: big });
  assert.equal(scan.status, 401); // parsed fine, then stopped by auth
});
