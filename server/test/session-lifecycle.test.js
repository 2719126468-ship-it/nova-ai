import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import request from 'supertest';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nova-session-lifecycle-'));
process.env.NODE_ENV = 'test';
process.env.PORT = '0';
process.env.WEB_ORIGIN = 'http://localhost:5173';
process.env.SESSION_SECRET = 'session-lifecycle-secret-with-more-than-32-characters';
process.env.PROVIDER_ENCRYPTION_KEY = 'session-lifecycle-provider-key-with-32-plus-characters';
process.env.DB_PATH = path.join(tempDir, 'session-lifecycle.sqlite');
process.env.AI_BASE_URL = '';
process.env.AI_API_KEY = '';
process.env.AI_MODEL = '';
process.env.AI_PROVIDERS_JSON = '';
process.env.AI_DEFAULT_MODEL = '';

let app;
let db;

const originHeaders = { Origin: 'http://localhost:5173', 'X-Requested-With': 'NOVA-Web' };
const email = 'session-lifecycle@example.com';
const oldPassword = 'session-lifecycle-old-password';
const newPassword = 'session-lifecycle-new-password';

before(async () => {
  const [{ createApp }, database] = await Promise.all([
    import('../src/app.js'),
    import('../src/db.js'),
  ]);
  app = createApp();
  db = database.db;
});

after(() => {
  db?.close();
  fs.rmSync(tempDir, { recursive: true, force: true });
});

function countSessions(userId) {
  return db.prepare('SELECT COUNT(*) AS count FROM sessions WHERE user_id=?').get(userId).count;
}

test('password change revokes every active session and requires the new password', async () => {
  const currentDevice = request.agent(app);
  await currentDevice.post('/api/v1/auth/register').set(originHeaders).send({
    email,
    name: 'Session Lifecycle',
    password: oldPassword,
  }).expect(201);

  const otherDevice = request.agent(app);
  await otherDevice.post('/api/v1/auth/login').set(originHeaders).send({
    email,
    password: oldPassword,
  }).expect(200);

  const user = db.prepare('SELECT id FROM users WHERE email=?').get(email);
  assert.equal(countSessions(user.id), 2, 'both devices should have independent sessions');

  const changed = await currentDevice.patch('/api/v1/auth/password').set(originHeaders).send({
    currentPassword: oldPassword,
    newPassword,
  }).expect(200);

  assert.equal(changed.body.success, true);
  assert.ok(changed.headers['set-cookie']?.some((cookie) => cookie.includes('nova_session=;')));
  assert.equal(countSessions(user.id), 0, 'password changes must revoke all sessions, not only the current device');

  await currentDevice.get('/api/v1/auth/me').expect(401);
  await otherDevice.get('/api/v1/auth/me').expect(401);
  await request(app).post('/api/v1/auth/login').set(originHeaders).send({
    email,
    password: oldPassword,
  }).expect(401);

  const reauthenticated = request.agent(app);
  await reauthenticated.post('/api/v1/auth/login').set(originHeaders).send({
    email,
    password: newPassword,
  }).expect(200);
  await reauthenticated.get('/api/v1/auth/me').expect(200);
  assert.equal(countSessions(user.id), 1);
});

test('logout revokes only the current device session', async () => {
  const currentDevice = request.agent(app);
  const logoutEmail = 'session-logout@example.com';
  const password = 'session-logout-password';
  await currentDevice.post('/api/v1/auth/register').set(originHeaders).send({
    email: logoutEmail,
    name: 'Logout Session',
    password,
  }).expect(201);

  const otherDevice = request.agent(app);
  await otherDevice.post('/api/v1/auth/login').set(originHeaders).send({
    email: logoutEmail,
    password,
  }).expect(200);

  const user = db.prepare('SELECT id FROM users WHERE email=?').get(logoutEmail);
  assert.equal(countSessions(user.id), 2);

  await currentDevice.post('/api/v1/auth/logout').set(originHeaders).expect(200);
  await currentDevice.get('/api/v1/auth/me').expect(401);
  await otherDevice.get('/api/v1/auth/me').expect(200);
  assert.equal(countSessions(user.id), 1, 'logging out on one device must not revoke another active device');
});
