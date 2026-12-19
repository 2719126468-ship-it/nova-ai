import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import Database from 'better-sqlite3';

function sha256File(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

export function verifyDatabase(file, { cleanupSidecars = false } = {}) {
  if (!fs.existsSync(file)) throw new Error('DATABASE_NOT_FOUND: ' + file);
  const handle = new Database(file, { readonly: true, fileMustExist: true });
  try {
    const rows = handle.prepare('PRAGMA integrity_check').all();
    const integrity = rows.map((row) => Object.values(row)[0]).join('; ');
    const tables = handle.prepare("SELECT COUNT(*) AS count FROM sqlite_master WHERE type='table'").get().count;
    const migrations = handle.prepare("SELECT COUNT(*) AS count FROM sqlite_master WHERE type='table' AND name='schema_migrations'").get().count
      ? handle.prepare('SELECT COALESCE(MAX(version),0) AS version FROM schema_migrations').get().version
      : null;
    return { ok: integrity === 'ok', integrity, tables, schemaVersion: migrations, bytes: fs.statSync(file).size };
  } finally {
    handle.close();
    // Live databases may have committed transactions in WAL. Only callers that
    // own an isolated backup/staging artifact may explicitly remove its sidecars.
    if (cleanupSidecars) {
      for (const suffix of ['-shm', '-wal']) {
        const sidecar = file + suffix;
        if (fs.existsSync(sidecar)) fs.rmSync(sidecar, { force: true });
      }
    }
  }
}

function pruneOldBackups(outDir, keep) {
  if (!Number.isInteger(keep) || keep < 1) return [];
  const files = fs.readdirSync(outDir)
    .filter((name) => /^nova-.*\.sqlite$/.test(name))
    .map((name) => ({ name, mtime: fs.statSync(path.join(outDir, name)).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime);
  const removed = [];
  for (const file of files.slice(keep)) {
    for (const suffix of ['', '.json', '-shm', '-wal']) {
      const target = path.join(outDir, file.name + suffix);
      if (fs.existsSync(target)) { fs.rmSync(target); removed.push(path.basename(target)); }
    }
  }
  return removed;
}

/** Consistent online backup of the live SQLite database, including WAL contents. */
export async function backupDatabase({ dbPath, outDir, keep = 7 }) {
  if (!dbPath || dbPath === ':memory:') throw new Error('BACKUP_UNSUPPORTED: in-memory database cannot be backed up.');
  if (!fs.existsSync(dbPath)) throw new Error('DATABASE_NOT_FOUND: ' + dbPath);
  fs.mkdirSync(outDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const file = path.join(outDir, 'nova-' + stamp + '.sqlite');
  const source = new Database(dbPath, { readonly: true, fileMustExist: true });
  try {
    await source.backup(file);
  } finally {
    source.close();
  }
  const report = verifyDatabase(file, { cleanupSidecars: true });
  if (!report.ok) {
    fs.rmSync(file, { force: true });
    throw new Error('BACKUP_INTEGRITY_FAILED: ' + report.integrity);
  }
  const manifest = {
    fileName: path.basename(file),
    createdAt: new Date().toISOString(),
    source: path.resolve(dbPath),
    bytes: report.bytes,
    sha256: sha256File(file),
    integrity: report.integrity,
    schemaVersion: report.schemaVersion,
    tables: report.tables,
  };
  fs.writeFileSync(file + '.json', JSON.stringify(manifest, null, 2) + '\n');
  pruneOldBackups(outDir, keep);
  return { ...manifest, file, filePath: file };
}

/**
 * Restore a verified backup over the configured database path. The current file
 * is moved aside (never deleted) so an operator can roll back.
 */
export function restoreDatabase({ backupFile, dbPath, keepCurrent = true }) {
  if (!backupFile || !dbPath || dbPath === ':memory:') {
    throw new Error('RESTORE_UNSUPPORTED: a file-backed database and backup are required.');
  }

  const sourceFile = path.resolve(backupFile);
  const targetFile = path.resolve(dbPath);
  if (sourceFile === targetFile) {
    throw new Error('RESTORE_SOURCE_IS_TARGET: backup and database paths must differ.');
  }
  if (!fs.existsSync(sourceFile)) throw new Error('DATABASE_NOT_FOUND: ' + sourceFile);

  fs.mkdirSync(path.dirname(targetFile), { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const restoreId = crypto.randomBytes(8).toString('hex');
  const stagedFile = targetFile + '.restore-' + restoreId + '.tmp';
  const previousFile = targetFile + '.pre-restore-' + stamp + '-' + restoreId;
  const sidecarSuffixes = ['-wal', '-shm'];
  const movedSidecars = [];
  let movedMain = false;
  let installed = false;
  let hasPrevious = false;
  let stagedCreated = false;

  try {
    // Copy and verify in the same directory first. A bad/incomplete backup must
    // never move or otherwise alter the configured database.
    if (fs.existsSync(stagedFile)) throw new Error('RESTORE_STAGING_PATH_EXISTS: ' + stagedFile);
    try {
      fs.copyFileSync(sourceFile, stagedFile, fs.constants.COPYFILE_EXCL);
      stagedCreated = true;
    } catch (error) {
      // copyFile may leave a partial destination after an I/O error. The random
      // path was checked above and is owned by this restore attempt.
      if (fs.existsSync(stagedFile)) fs.rmSync(stagedFile, { force: true });
      throw error;
    }
    const staged = verifyDatabase(stagedFile, { cleanupSidecars: true });
    if (!staged.ok) throw new Error('RESTORE_INTEGRITY_FAILED: ' + staged.integrity);

    // Keep the live database and its WAL state together as one rollback point.
    // The API must be stopped before restore, but preserving sidecars also makes
    // the rollback copy safe if a clean shutdown left them behind.
    if (fs.existsSync(targetFile) || sidecarSuffixes.some((suffix) => fs.existsSync(targetFile + suffix))) {
      if (fs.existsSync(previousFile) || sidecarSuffixes.some((suffix) => fs.existsSync(previousFile + suffix))) {
        throw new Error('RESTORE_ROLLBACK_PATH_EXISTS: ' + previousFile);
      }
      if (fs.existsSync(targetFile)) {
        fs.renameSync(targetFile, previousFile);
        movedMain = true;
        hasPrevious = true;
      }
      for (const suffix of sidecarSuffixes) {
        const currentSidecar = targetFile + suffix;
        if (fs.existsSync(currentSidecar)) {
          fs.renameSync(currentSidecar, previousFile + suffix);
          movedSidecars.push(suffix);
          hasPrevious = true;
        }
      }
    }

    // Both paths are in the same directory, so the verified replacement is an
    // atomic rename rather than a copy over the configured database.
    fs.renameSync(stagedFile, targetFile);
    installed = true;

    const restored = verifyDatabase(targetFile);
    if (!restored.ok) throw new Error('RESTORE_VERIFY_FAILED: ' + restored.integrity);

    let retainedPrevious = hasPrevious ? previousFile : null;
    if (!keepCurrent && retainedPrevious) {
      // Discard the rollback point only after the replacement has passed its
      // post-install integrity check. If cleanup is blocked, report the retained
      // path rather than risking the successfully restored database.
      try {
        for (const suffix of sidecarSuffixes) fs.rmSync(previousFile + suffix, { force: true });
        if (movedMain) fs.rmSync(previousFile, { force: true });
      } catch {
        // A leftover rollback file is safer than turning a successful restore
        // into a partially destructive failure.
      }
      if (!fs.existsSync(previousFile) && !sidecarSuffixes.some((suffix) => fs.existsSync(previousFile + suffix))) {
        retainedPrevious = null;
      }
    }

    return { restoredTo: targetFile, previousFile: retainedPrevious, ...restored };
  } catch (error) {
    const rollbackFailures = [];
    const attemptRollback = (operation) => {
      try { operation(); } catch (rollbackError) { rollbackFailures.push(rollbackError.message); }
    };

    if (installed) {
      attemptRollback(() => fs.rmSync(targetFile, { force: true }));
      for (const suffix of sidecarSuffixes) {
        attemptRollback(() => fs.rmSync(targetFile + suffix, { force: true }));
      }
    }
    if (movedMain && fs.existsSync(previousFile)) {
      attemptRollback(() => fs.renameSync(previousFile, targetFile));
    }
    for (const suffix of movedSidecars) {
      const savedSidecar = previousFile + suffix;
      if (fs.existsSync(savedSidecar)) {
        attemptRollback(() => fs.renameSync(savedSidecar, targetFile + suffix));
      }
    }

    if (rollbackFailures.length) {
      error.message += '; RESTORE_ROLLBACK_FAILED: ' + rollbackFailures.join('; ');
    }
    throw error;
  } finally {
    if (stagedCreated) {
      for (const file of [stagedFile, stagedFile + '-wal', stagedFile + '-shm']) {
        try { fs.rmSync(file, { force: true }); } catch { /* best-effort staging cleanup */ }
      }
    }
  }
}
