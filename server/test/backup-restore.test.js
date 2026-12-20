import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import Database from 'better-sqlite3';
import { backupDatabase, restoreDatabase } from '../src/services/backup.js';

function createRecordsDatabase(file, value, { wal = false } = {}) {
  const database = new Database(file);
  if (wal) database.pragma('journal_mode = WAL');
  database.exec('CREATE TABLE records (value TEXT NOT NULL)');
  database.prepare('INSERT INTO records(value) VALUES (?)').run(value);
  return database;
}

function readRecords(file) {
  const database = new Database(file, { readonly: true, fileMustExist: true });
  try {
    return database.prepare('SELECT value FROM records ORDER BY rowid').all().map((row) => row.value);
  } finally {
    database.close();
  }
}

test('restore atomically installs a verified backup and preserves the current database and sidecars as a rollback point', async (context) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nova-restore-wal-'));
  const sourceFile = path.join(directory, 'source.sqlite');
  const targetFile = path.join(directory, 'target.sqlite');
  const backupDir = path.join(directory, 'backups');
  let source;
  let target;

  context.after(() => {
    for (const database of [source, target]) {
      try { database?.close(); } catch { /* cleanup */ }
    }
    fs.rmSync(directory, { recursive: true, force: true });
  });

  source = createRecordsDatabase(sourceFile, 'backup-record', { wal: true });
  target = createRecordsDatabase(targetFile, 'live-record', { wal: true });
  assert.ok(fs.existsSync(targetFile + '-wal'), 'the live test database must have a WAL file');
  assert.ok(fs.existsSync(targetFile + '-shm'), 'the live test database must have a shared-memory file');

  const backup = await backupDatabase({ dbPath: sourceFile, outDir: backupDir, keep: 3 });
  assert.equal(backup.integrity, 'ok');
  assert.ok(fs.existsSync(backup.file));
  assert.ok(fs.existsSync(backup.file + '.json'));

  // A real deployment stops the API before restore. Close the test handles,
  // then recreate empty sidecar entries to verify they move with the old file.
  source.close();
  source = null;
  target.close();
  target = null;
  fs.writeFileSync(targetFile + '-wal', '');
  fs.writeFileSync(targetFile + '-shm', '');

  const restored = restoreDatabase({ backupFile: backup.file, dbPath: targetFile, keepCurrent: true });
  assert.equal(restored.ok, true);
  assert.ok(restored.previousFile);
  assert.ok(fs.existsSync(restored.previousFile));
  assert.ok(fs.existsSync(restored.previousFile + '-wal'), 'the old WAL sidecar must move with the rollback database');
  assert.ok(fs.existsSync(restored.previousFile + '-shm'), 'the old shared-memory sidecar must move with the rollback database');
  assert.deepEqual(readRecords(targetFile), ['backup-record']);
  assert.deepEqual(readRecords(restored.previousFile), ['live-record']);
});

test('an invalid backup leaves the configured database and directory contents untouched', (context) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nova-restore-invalid-'));
  const targetFile = path.join(directory, 'current.sqlite');
  const invalidBackup = path.join(directory, 'invalid.sqlite');
  const current = createRecordsDatabase(targetFile, 'keep-this-record');
  fs.writeFileSync(invalidBackup, 'this is not a SQLite database');

  context.after(() => {
    try { current.close(); } catch { /* cleanup */ }
    fs.rmSync(directory, { recursive: true, force: true });
  });

  const before = fs.readdirSync(directory).sort();
  assert.throws(
    () => restoreDatabase({ backupFile: invalidBackup, dbPath: targetFile, keepCurrent: true }),
    /SQLITE_NOTADB|file is not a database/i,
  );
  assert.deepEqual(readRecords(targetFile), ['keep-this-record']);
  assert.deepEqual(fs.readdirSync(directory).sort(), before, 'failed staging must leave no temporary or rollback artifacts');
});

test('keepCurrent=false retains the complete rollback set when sidecars are present', async (context) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nova-restore-retain-sidecars-'));
  const sourceFile = path.join(directory, 'source.sqlite');
  const targetFile = path.join(directory, 'target.sqlite');
  const backupDir = path.join(directory, 'backups');
  let source;
  let target;

  context.after(() => {
    for (const database of [source, target]) {
      try { database?.close(); } catch { /* cleanup */ }
    }
    fs.rmSync(directory, { recursive: true, force: true });
  });

  source = createRecordsDatabase(sourceFile, 'replacement-record');
  target = createRecordsDatabase(targetFile, 'rollback-record');
  source.close();
  source = null;
  target.close();
  target = null;

  // Model sidecars left by a stopped WAL-mode database. The test verifies
  // cleanup policy without touching a configured or production database.
  fs.writeFileSync(targetFile + '-wal', '');
  fs.writeFileSync(targetFile + '-shm', '');
  const backup = await backupDatabase({ dbPath: sourceFile, outDir: backupDir, keep: 2 });

  const restored = restoreDatabase({
    backupFile: backup.file,
    dbPath: targetFile,
    keepCurrent: false,
  });

  assert.equal(restored.ok, true);
  assert.ok(restored.previousFile, 'the rollback set must be reported as retained');
  assert.ok(fs.existsSync(restored.previousFile), 'the rollback database must remain intact');
  assert.ok(fs.existsSync(restored.previousFile + '-wal'), 'the rollback WAL must not be partially deleted');
  assert.ok(fs.existsSync(restored.previousFile + '-shm'), 'the rollback SHM must not be partially deleted');
  assert.deepEqual(readRecords(targetFile), ['replacement-record']);
  assert.deepEqual(readRecords(restored.previousFile), ['rollback-record']);
});
