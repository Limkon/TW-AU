import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const project = fileURLToPath(new URL('..', import.meta.url));
async function availablePort() {
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  await new Promise(resolve => server.close(resolve));
  return port;
}

test('Node adapter serves assets and exercises authenticated API against file-backed KV', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'tw-au-audit-'));
  const port = await availablePort();
  const child = spawn(process.execPath, ['node-server.mjs'], {
    cwd: project,
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), DATA_DIR: join(dataDir, 'kv'), ENCRYPTION_KEY: randomBytes(32).toString('base64url'), ALLOW_REGISTRATION: 'false' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let logs = '';
  child.stdout.setEncoding('utf8').on('data', chunk => { logs += chunk; });
  child.stderr.setEncoding('utf8').on('data', chunk => { logs += chunk; });
  const base = `http://127.0.0.1:${port}`;
  t.after(async () => {
    child.kill('SIGTERM');
    await Promise.race([once(child, 'exit'), delay(2000)]);
    await rm(dataDir, { recursive: true, force: true });
  });
  let listening = false;
  for (let i = 0; i < 50; i++) {
    if (child.exitCode !== null) throw new Error(`Node server exited early: ${logs}`);
    try { const response = await fetch(`${base}/api/health`); if (response.ok) { listening = true; break; } } catch {}
    await delay(50);
  }
  assert.equal(listening, true, `server did not become ready: ${logs}`);
  const page = await fetch(base);
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-type'), /text\/html/);
  const idleModule=await fetch(`${base}/idle-session.js`);
  assert.equal(idleModule.status,200);
  assert.match(idleModule.headers.get('content-type'),/javascript/);
  assert.match(await idleModule.text(),/isIdleExpired/);
  const config = await (await fetch(`${base}/api/config`)).json();
  assert.equal(config.firstRun, true);
  assert.equal(config.encryptionReady, true);
  const registration = await fetch(`${base}/api/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'node-owner', password: 'long-secure-password', passwordConfirm: 'long-secure-password' }) });
  assert.equal(registration.status, 200);
  assert.ok(registration.headers.get('set-cookie')?.includes('HttpOnly'));
  const cookie = registration.headers.get('set-cookie').split(';')[0];
  const me = await fetch(`${base}/api/me`, { headers: { cookie } });
  assert.equal((await me.json()).username, 'node-owner');
  const missing = await fetch(`${base}/not-found`);
  assert.equal(missing.status, 404);
});
