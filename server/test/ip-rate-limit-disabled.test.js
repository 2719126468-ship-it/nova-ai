import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import request from 'supertest';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nova-ip-rate-limit-disabled-'));
process.env.NODE_ENV = 'test';
process.env.PORT = '4000';
process.env.WEB_ORIGIN = 'http://localhost:5173';
process.env.SESSION_SECRET = 'ip-rate-limit-disabled-session-secret-long';
process.env.PROVIDER_ENCRYPTION_KEY = 'ip-rate-limit-disabled-provider-key-long';
process.env.DB_PATH = path.join(tempDir, 'test.sqlite');
process.env.AI_BASE_URL = '';
process.env.AI_API_KEY = '';
process.env.AI_MODEL = '';
process.env.AI_PROVIDERS_JSON = '';
process.env.AI_DEFAULT_MODEL = '';
process.env.TRUST_PROXY_HOPS = '';
process.env.AI_GENERATION_IP_LIMIT = '1';

let app;
let db;

before(async () => {
  const [{ createApp }, database] = await Promise.all([
    import('../src/app.js'),
    import('../src/db.js'),
  ]);
  app = createApp();
  db = database.db;
});

after(async () => {
  db?.close();
  fs.rmSync(tempDir, { recursive: true, force: true });
});

const originHeaders = { Origin: 'http://localhost:5173', 'X-Requested-With': 'NOVA-Web' };

async function createAccountAndConversation(email) {
  const agent = request.agent(app);
  await agent.post('/api/v1/auth/register').set(originHeaders).send({
    email,
    name: 'Unconfigured IP Limit Tester',
    password: 'ip-rate-limit-disabled-password',
  }).expect(201);
  const created = await agent.post('/api/v1/conversations').set(originHeaders)
    .send({ title: 'Default IP limiter behavior' }).expect(201);
  return { agent, conversationId: created.body.conversation.id };
}

test('unset TRUST_PROXY_HOPS keeps the additional IP limiter disabled for backward compatibility', async () => {
  assert.equal(app.get('trust proxy'), false);
  const first = await createAccountAndConversation('ip-limit-disabled-first@example.com');
  const second = await createAccountAndConversation('ip-limit-disabled-second@example.com');

  for (const [account, forwardedFor] of [
    [first, '203.0.113.31'],
    [second, '203.0.113.32'],
  ]) {
    const response = await account.agent
      .post('/api/v1/conversations/' + account.conversationId + '/messages/stream')
      .set(originHeaders)
      .set('X-Forwarded-For', forwardedFor)
      .send({ content: 'No provider is configured; the IP limiter should remain disabled.' });
    assert.equal(response.status, 503);
    assert.notEqual(response.body.error, 'AI_IP_RATE_LIMITED');
  }
});
