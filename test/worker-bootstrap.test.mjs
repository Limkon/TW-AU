import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import worker from '../worker.js';

class MemoryKV {
  constructor() { this.items = new Map(); }
  async get(key, type) {
    const value = this.items.get(key);
    if (value === undefined) return null;
    return type === 'json' ? JSON.parse(value) : value;
  }
  async put(key, value) { this.items.set(key, String(value)); }
  async delete(key) { this.items.delete(key); }
  async list({ prefix = '', limit = 1000 } = {}) {
    return { keys: [...this.items.keys()].filter(name => name.startsWith(prefix)).slice(0, limit).map(name => ({ name })) };
  }
}
const makeEnv = (kv, overrides = {}) => ({ AUTH_KV: kv, SESSION_DAYS: '7', ALLOW_REGISTRATION: 'false', ...overrides });
const request = (path, method = 'GET', body, headers = {}) => new Request(`https://auth.test${path}`, {
  method,
  headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});
const registrationBody = (username, password) => ({ username, password, passwordConfirm: password });

test('fresh setup fails closed without a stable encryption key', async () => {
  const kv = new MemoryKV(), env = makeEnv(kv);
  const config = await worker.fetch(request('/api/config'), env);
  assert.equal((await config.json()).encryptionReady, false);
  const response = await worker.fetch(request('/api/register', 'POST', registrationBody('admin','long-secure-password')), env);
  assert.equal(response.status, 503);
  assert.equal(kv.items.has('user:admin'), false);
});

test('first administrator may choose a username without entering the configured bootstrap token', async () => {
  const kv = new MemoryKV(), key = randomBytes(32).toString('base64url'), token = randomBytes(32).toString('base64url');
  const env = makeEnv(kv, { ENCRYPTION_KEY: key, INITIAL_ADMIN_TOKEN: token });
  const config = await (await worker.fetch(request('/api/config'), env)).json();
  assert.equal(config.firstRunReady, true);
  const created = await worker.fetch(request('/api/register', 'POST', registrationBody('my-own-name','long-secure-password')), env);
  assert.equal(created.status, 200);
  assert.ok(created.headers.get('set-cookie')?.includes('HttpOnly'));
  assert.equal(kv.items.has('user:my-own-name'), true);
  assert.equal(kv.items.get('system:owner'), 'my-own-name');
  const secondClaim = await worker.fetch(request('/api/register', 'POST', registrationBody('another-name','long-secure-password')), env);
  assert.equal(secondClaim.status, 403);
  assert.equal(kv.items.has('user:another-name'), false);
});

test('first account setup does not require a bootstrap token in deployment configuration', async () => {
  const kv = new MemoryKV(), key = randomBytes(32).toString('base64url');
  const env = makeEnv(kv, { ENCRYPTION_KEY: key });
  const config = await (await worker.fetch(request('/api/config'), env)).json();
  assert.equal(config.bootstrapReady, true);
  assert.equal(config.firstRunReady, true);
  const created = await worker.fetch(request('/api/register', 'POST', registrationBody('owner','long-secure-password')), env);
  assert.equal(created.status, 200);
});

test('configured encryption key rotation is rejected', async () => {
  const kv = new MemoryKV(), firstKey = randomBytes(32).toString('base64url');
  await worker.fetch(request('/api/config'), makeEnv(kv, { ENCRYPTION_KEY: firstKey }));
  const config = await (await worker.fetch(request('/api/config'), makeEnv(kv, { ENCRYPTION_KEY: randomBytes(32).toString('base64url') }))).json();
  assert.equal(config.encryptionReady, false);
});
