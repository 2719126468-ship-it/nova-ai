import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

test('Vite dev and preview scripts do not override the loopback host default', () => {
  const clientPackage = JSON.parse(
    fs.readFileSync(path.join(repoRoot, 'client/package.json'), 'utf8'),
  );
  const viteConfig = fs.readFileSync(path.join(repoRoot, 'client/vite.config.js'), 'utf8');

  assert.equal(clientPackage.scripts.dev, 'vite');
  assert.equal(clientPackage.scripts.preview, 'vite preview');
  assert.doesNotMatch(clientPackage.scripts.dev, /--host(?:=|\\s+)0\\.0\\.0\\.0/);
  assert.doesNotMatch(clientPackage.scripts.preview, /--host(?:=|\\s+)0\\.0\\.0\\.0/);
  assert.match(viteConfig, /server:\\s*\\{[^}]*host:\\s*['"]127\\.0\\.0\\.1['"]/s);
  assert.match(viteConfig, /preview:\\s*\\{[^}]*host:\\s*['"]127\\.0\\.0\\.1['"]/s);
});
