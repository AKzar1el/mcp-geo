import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

function readVersion(path: string): string {
  return (JSON.parse(readFileSync(path, 'utf8')) as { version: string }).version;
}

test('published metadata and Worker server info track the package version', () => {
  const packageVersion = readVersion('package.json');
  const workerSource = readFileSync('src/index.ts', 'utf8');
  const workerVersion = workerSource.match(/const SERVER_VERSION = '([^']+)'/)?.[1];

  assert.equal(readVersion('.cursor-plugin/plugin.json'), packageVersion);
  assert.equal(readVersion('.claude-plugin/plugin.json'), packageVersion);
  assert.equal(readVersion('gemini-extension.json'), packageVersion);
  const lock = JSON.parse(readFileSync('package-lock.json', 'utf8'));
  const registry = JSON.parse(readFileSync('server.json', 'utf8'));
  assert.equal(lock.version, packageVersion);
  assert.equal(lock.packages[''].version, packageVersion);
  assert.equal(readVersion('manifest.json'), packageVersion);
  assert.equal(registry.version, packageVersion);
  assert.equal(registry.packages[0].version, packageVersion);
  assert.equal(workerVersion, packageVersion);
});
