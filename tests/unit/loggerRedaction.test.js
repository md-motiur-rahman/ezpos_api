import { test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import pino from 'pino';
import pinoHttp from 'pino-http';
import request from 'supertest';
import { REDACT_PATHS } from '../../src/utils/logger.js';

test('request logs never contain login tokens or cookies', async () => {
  let output = '';
  const testLogger = pino({ redact: REDACT_PATHS }, { write: (line) => (output += line) });
  const app = express();
  app.use(pinoHttp({ logger: testLogger }));
  app.get('/ping', (req, res) => res.cookie('refreshToken', 'secret-set-cookie').send('ok'));

  await request(app)
    .get('/ping')
    .set('Authorization', 'Bearer secret-bearer')
    .set('Cookie', 'refreshToken=secret-cookie');

  assert.match(output, /"url":"\/ping"/);
  assert.doesNotMatch(output, /secret-/);
});
