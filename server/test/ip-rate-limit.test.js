import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import request from 'supertest';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nova-ip-rate-limit-'));
process.env.NODE_ENV = 'test';
process.env.PORT = '4000';
process.env.WEB_ORIGIN = 'http://localhost:5173';
process.env.SESSION_SECRET = 'ip-rate-limit-test-session-secret-long-enough';
process.env.PROVIDER_ENCRYPTION_KEY = 'ip-rate-limit-provider-encryption-key-long';
process.env.DB_PATH = path.join(tempDir, 'test.sqlite');
process.env.AI_BASE_URL = '';
process.env.AI_API_KEY = '';
process.env.AI_MODEL = '';
process.env.AI_PROVIDERS_JSON = '';
process.env.AI_DEFAULT_MODEL = '';
process.env.TRUST_PROXY_HOPS = '1';
process.env.AI_GENERATION_IP_LIMIT = '2';

let trustedApp;
let directApp;
let db;
let config;
let assertConfig;

before(async () => {
  const [{ createApp }, database, appConfig] = await Promise.all([
    import('../src/app.js'),
    import('../src/db.js'),
    import('../src/config.js'),
  ]);
  trustedApp = createApp();
  directApp = createApp();
  directApp.set('trust proxy', 0);
  db = database.db;
  config = appConfig.config;
  assertConfig = appConfig.assertConfig;
});

after(async () => {
  db?.close();
  fs.rmSync(tempDir, { recursive: true, force: true });
});

const originHeaders = { Origin: 'http://localhost:5173', 'X-Requested-With': 'NOVA-Web' };

async function createAccountAndConversation(app, email) {
  const agent = request.agent(app);
  await agent.post('/api/v1/auth/register').set(originHeaders).send({
    email,
    name: 'Rate Limit Tester',
    password: 'ip-rate-limit-test-password',
  }).expect(201);
  const created = await agent.post('/api/v1/conversations').set(originHeaders)
    .send({ title: 'IP rate limit test' }).expect(201);
  return { agent, conversationId: created.body.conversation.id };
}

function sendGeneration({ agent, conversationId, forwardedFor }) {
  return agent.post('/api/v1/conversations/' + conversationId + '/messages/stream')
    .set(originHeaders)
    .set('X-Forwarded-For', forwardedFor)
    .send({ content: 'A request that should be rejected because no model is configured.' });
}

test('trusted proxy IP limit is shared across accounts and uses the proxy-appended client address', async () => {
  const first = await createAccountAndConversation(trustedApp, 'ip-limit-first@example.com');
  const second = await createAccountAndConversation(trustedApp, 'ip-limit-second@example.com');
  const third = await createAccountAndConversation(trustedApp, 'ip-limit-third@example.com');

  const firstRequest = await sendGeneration({
    ...first,
    forwardedFor: '198.51.100.77, 203.0.113.10',
  });
  assert.equal(firstRequest.status, 503);

  const secondRequest = await sendGeneration({
    ...second,
    forwardedFor: '192.0.2.55, 203.0.113.10',
  });
  assert.equal(secondRequest.status, 503);

  const thirdRequest = await sendGeneration({
    ...third,
    forwardedFor: '203.0.113.10',
  });
  assert.equal(thirdRequest.status, 429);
  assert.equal(thirdRequest.body.error, 'AI_IP_RATE_LIMITED');

  const differentClient = await sendGeneration({
    ...third,
    forwardedFor: '203.0.113.11',
  });
  assert.equal(differentClient.status, 503);
  assert.notEqual(differentClient.body.error, 'AI_IP_RATE_LIMITED');
});

test('direct mode ignores spoofed X-Forwarded-For and still limits the socket IP', async () => {
  const first = await createAccountAndConversation(directApp, 'ip-direct-first@example.com');
  const second = await createAccountAndConversation(directApp, 'ip-direct-second@example.com');
  const third = await createAccountAndConversation(directApp, 'ip-direct-third@example.com');

  const firstRequest = await sendGeneration({
    ...first,
    forwardedFor: '203.0.113.21',
  });
  assert.equal(firstRequest.status, 503);

  const secondRequest = await sendGeneration({
    ...second,
    forwardedFor: '203.0.113.22',
  });
  assert.equal(secondRequest.status, 503);

  const thirdRequest = await sendGeneration({
    ...third,
    forwardedFor: '203.0.113.23',
  });
  assert.equal(thirdRequest.status, 429);
  assert.equal(thirdRequest.body.error, 'AI_IP_RATE_LIMITED');
});

test('proxy hop and IP limit configuration rejects unsafe values', () => {
  const previous = {
    port: config.port,
    trustProxyHops: config.trustProxyHops,
    aiGenerationIpLimit: config.aiGenerationIpLimit,
  };
  config.port = 4000;
  config.trustProxyHops = 1.5;
  assert.throws(() => assertConfig(), /TRUST_PROXY_HOPS/);
  config.trustProxyHops = 1;
  config.aiGenerationIpLimit = 0;
  assert.throws(() => assertConfig(), /AI_GENERATION_IP_LIMIT/);
  Object.assign(config, previous);
});
