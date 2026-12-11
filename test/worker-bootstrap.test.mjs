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
const bootstrapBody=(username,password,token)=>({username,password,passwordConfirm:password,bootstrapToken:token});

test('fresh setup fails closed without a stable encryption key', async () => {
  const kv = new MemoryKV(), env = makeEnv(kv);
  const config = await worker.fetch(request('/api/config'), env);
  assert.equal((await config.json()).encryptionReady, false);
  const response = await worker.fetch(request('/api/register', 'POST', bootstrapBody('admin','long-secure-password','T'.repeat(43))), env);
  assert.equal(response.status, 503);
  assert.equal(kv.items.has('user:admin'), false);
});

test('first administrator is bound to configured username and bootstrap token', async () => {
  const kv = new MemoryKV(), key = randomBytes(32).toString('base64url'), token = randomBytes(32).toString('base64url');
  const env = makeEnv(kv, { ENCRYPTION_KEY: key, INITIAL_ADMIN_USERNAME: 'admin', INITIAL_ADMIN_TOKEN: token });
  const config = await (await worker.fetch(request('/api/config'), env)).json();
  assert.equal(config.firstRunReady, true);
  const wrongUser = await worker.fetch(request('/api/register', 'POST', bootstrapBody('attacker','long-secure-password',token)), env);
  assert.equal(wrongUser.status, 403);
  const wrongToken = await worker.fetch(request('/api/register', 'POST', bootstrapBody('admin','long-secure-password','W'.repeat(43))), env);
  assert.equal(wrongToken.status, 403);
  const created = await worker.fetch(request('/api/register', 'POST', bootstrapBody('admin','long-secure-password',token)), env);
  assert.equal(created.status, 200);
  assert.ok(created.headers.get('set-cookie')?.includes('HttpOnly'));
  assert.equal(kv.items.has('user:attacker'), false);
  assert.equal(kv.items.has('system:owner'), true);
});

test('simultaneous bootstrap requests cannot claim different owner usernames', async () => {
  const kv = new MemoryKV(), key = randomBytes(32).toString('base64url'), token = randomBytes(32).toString('base64url');
  const env = makeEnv(kv, { ENCRYPTION_KEY: key, INITIAL_ADMIN_USERNAME: 'admin', INITIAL_ADMIN_TOKEN: token });
  const [admin, attacker] = await Promise.all([
    worker.fetch(request('/api/register', 'POST', bootstrapBody('admin','long-secure-password',token)), env),
    worker.fetch(request('/api/register', 'POST', bootstrapBody('attacker','long-secure-password',token)), env),
  ]);
  assert.equal(admin.status, 200);
  assert.equal(attacker.status, 403);
  assert.deepEqual([...kv.items.keys()].filter(name=>name.startsWith('user:')), ['user:admin']);
});

test('registration endpoint rate limits repeated bootstrap attempts', async () => {
  const kv = new MemoryKV(), key = randomBytes(32).toString('base64url'), token = randomBytes(32).toString('base64url');
  const env = makeEnv(kv, { ENCRYPTION_KEY: key, INITIAL_ADMIN_USERNAME: 'admin', INITIAL_ADMIN_TOKEN: token });
  for (let i=0;i<10;i++) {
    const response = await worker.fetch(request('/api/register','POST',bootstrapBody('admin','long-secure-password','X'.repeat(43))),env);
    assert.equal(response.status,403);
  }
  const limited = await worker.fetch(request('/api/register','POST',bootstrapBody('admin','long-secure-password','X'.repeat(43))),env);
  assert.equal(limited.status,429);
});

test('configured encryption key rotation is rejected', async () => {
  const kv = new MemoryKV(), firstKey = randomBytes(32).toString('base64url');
  await worker.fetch(request('/api/config'), makeEnv(kv, { ENCRYPTION_KEY: firstKey }));
  const config = await (await worker.fetch(request('/api/config'), makeEnv(kv, { ENCRYPTION_KEY: randomBytes(32).toString('base64url') }))).json();
  assert.equal(config.encryptionReady, false);
});
