import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import Database from 'better-sqlite3';
import { backupDatabase, verifyDatabase } from '../src/services/backup.js';

test('verifyDatabase preserves WAL sidecars and committed data on a live database', (context) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nova-verify-live-wal-'));
  const file = path.join(directory, 'live.sqlite');
  const database = new Database(file);
  context.after(() => {
    try { database.close(); } catch { /* cleanup */ }
    fs.rmSync(directory, { recursive: true, force: true });
  });

  database.pragma('journal_mode = WAL');
  database.exec('CREATE TABLE records (value TEXT NOT NULL)');
  database.prepare('INSERT INTO records(value) VALUES (?)').run('committed-wal-record');
  assert.ok(fs.existsSync(file + '-wal'));
  assert.ok(fs.existsSync(file + '-shm'));

  const report = verifyDatabase(file);
  assert.equal(report.ok, true);
  assert.ok(fs.existsSync(file + '-wal'), 'verification must not remove the live WAL');
  assert.ok(fs.existsSync(file + '-shm'), 'verification must not remove the live SHM');

  assert.deepEqual(database.prepare('SELECT value FROM records').all().map((row) => row.value), ['committed-wal-record']);
  const reader = new Database(file, { readonly: true, fileMustExist: true });
  try {
    assert.deepEqual(reader.prepare('SELECT value FROM records').all().map((row) => row.value), ['committed-wal-record']);
  } finally {
    reader.close();
  }
});

test('backupDatabase explicitly cleans sidecars from its isolated backup artifact', async (context) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nova-backup-artifact-'));
  const sourceFile = path.join(directory, 'source.sqlite');
  const backupDir = path.join(directory, 'backups');
  const database = new Database(sourceFile);
  context.after(() => {
    try { database.close(); } catch { /* cleanup */ }
    fs.rmSync(directory, { recursive: true, force: true });
  });

  database.pragma('journal_mode = WAL');
  database.exec('CREATE TABLE records (value TEXT NOT NULL)');
  database.prepare('INSERT INTO records(value) VALUES (?)').run('backup-record');

  const backup = await backupDatabase({ dbPath: sourceFile, outDir: backupDir, keep: 2 });
  assert.equal(backup.integrity, 'ok');
  assert.ok(fs.existsSync(backup.file));
  assert.equal(fs.existsSync(backup.file + '-wal'), false);
  assert.equal(fs.existsSync(backup.file + '-shm'), false);

  const restored = new Database(backup.file, { readonly: true, fileMustExist: true });
  try {
    assert.deepEqual(restored.prepare('SELECT value FROM records').all().map((row) => row.value), ['backup-record']);
  } finally {
    restored.close();
  }
});
