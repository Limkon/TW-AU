import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const htmlPromise = readFile(new URL('../index.html', import.meta.url), 'utf8');

test('automatic and manual backup writes are serialized in one page', async () => {
  const html = await htmlPromise;
  const declaration = html.match(/let backupWriteQueue=Promise\.resolve\(\);function uploadBackup\(cfg\)\{[^\n]+/);
  assert.ok(declaration, 'page has a shared backup write queue');
  let active = 0;
  let maxActive = 0;
  const starts = [];
  const releases = [];
  const context = {
    uploadBackupUnlocked: async value => {
      active++;
      maxActive = Math.max(maxActive, active);
      starts.push(value);
      await new Promise(resolve => releases.push(resolve));
      active--;
      return value;
    },
  };
  vm.runInNewContext(`${declaration[0]}\nglobalThis.enqueue=uploadBackup;`, context);
  const first = context.enqueue('manual');
  const second = context.enqueue('automatic');
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(starts, ['manual']);
  releases.shift()();
  assert.equal(await first, 'manual');
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(starts, ['manual', 'automatic']);
  releases.shift()();
  assert.equal(await second, 'automatic');
  assert.equal(maxActive, 1);
});

test('restore chooses the newest successfully decrypted temp or primary copy', async () => {
  const html = await htmlPromise;
  const declaration = html.match(/async function decryptStorageBackup\(result,password\)\{[^\n]+/);
  assert.ok(declaration, 'page has a recovery selector for the staged copy');
  const context = { decryptBackupBlob: async blob => { if (blob.bad) throw new Error('damaged'); return blob.data; } };
  vm.runInNewContext(`${declaration[0]}\nglobalThis.restore=decryptStorageBackup;`, context);
  const result = await context.restore({ blob: { data: { createdAt: '2026-01-01T00:00:00Z' } }, fallbackBlob: { data: { createdAt: '2026-01-02T00:00:00Z' } } }, 'password');
  assert.equal(result.recovered, true);
  assert.equal(result.data.createdAt, '2026-01-02T00:00:00Z');
  const damaged = await context.restore({ blob: { bad: true }, fallbackBlob: { data: { createdAt: '2026-01-03T00:00:00Z' } } }, 'password');
  assert.equal(damaged.recovered, true);
  assert.equal(damaged.data.createdAt, '2026-01-03T00:00:00Z');
});
