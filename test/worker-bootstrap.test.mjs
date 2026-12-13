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

test('concurrent first registrations in the same worker isolate only claim one owner', async () => {
  const kv = new MemoryKV(), env = makeEnv(kv, { ENCRYPTION_KEY: randomBytes(32).toString('base64url') });
  const results = await Promise.all(['owner-one','owner-two'].map(username => worker.fetch(request('/api/register','POST',registrationBody(username,'long-secure-password')),env)));
  assert.deepEqual(results.map(response => response.status).sort(), [200,403]);
  assert.equal([...kv.items.keys()].filter(key => key.startsWith('user:')).length, 1);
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

test('login, session, account save/delete and logout API paths enforce authentication and password checks', async () => {
  const kv = new MemoryKV(), env = makeEnv(kv, { ENCRYPTION_KEY: randomBytes(32).toString('base64url') });
  const registered = await worker.fetch(request('/api/register','POST',registrationBody('api-owner','long-secure-password')),env);
  const cookie = registered.headers.get('set-cookie').split(';')[0];
  assert.equal((await worker.fetch(request('/api/me'),env)).status,401);
  const loginResponse = await worker.fetch(request('/api/login','POST',{username:'api-owner',password:'long-secure-password'}),env);
  assert.equal(loginResponse.status,200);
  const loginCookie=loginResponse.headers.get('set-cookie').split(';')[0];
  assert.equal((await worker.fetch(request('/api/me','GET',undefined,{cookie:loginCookie}),env)).status,200);
  const account={issuer:'Example',account:'person@example.com',secret:'JBSWY3DPEHPK3PXP',digits:6,period:30};
  assert.equal((await worker.fetch(request('/api/accounts','PUT',{accounts:[account]},{cookie:loginCookie}),env)).status,200);
  const denied=await worker.fetch(request('/api/accounts/delete','POST',{index:0,password:'wrong-password',account},{cookie:loginCookie}),env);
  assert.equal(denied.status,403);
  const userRecord=JSON.parse(kv.items.get('user:api-owner'));userRecord.iterations=999999999;await kv.put('user:api-owner',JSON.stringify(userRecord));
  const badHashParams=await worker.fetch(request('/api/accounts/delete','POST',{index:0,password:'long-secure-password',account},{cookie:loginCookie}),env);
  assert.equal(badHashParams.status,403);
  userRecord.iterations=100000;await kv.put('user:api-owner',JSON.stringify(userRecord));
  const deleted=await worker.fetch(request('/api/accounts/delete','POST',{index:0,password:'long-secure-password',account},{cookie:loginCookie}),env);
  assert.equal(deleted.status,200);
  const logout=await worker.fetch(request('/api/logout','POST',{}, {cookie:loginCookie}),env);
  assert.equal(logout.status,200);
  assert.match(logout.headers.get('set-cookie'),/Max-Age=0/);
  assert.equal((await worker.fetch(request('/api/accounts','GET'),env)).status,401);
  assert.ok(cookie.startsWith('sid='));
});

test('configured encryption key rotation is rejected', async () => {
  const kv = new MemoryKV(), firstKey = randomBytes(32).toString('base64url');
  await worker.fetch(request('/api/config'), makeEnv(kv, { ENCRYPTION_KEY: firstKey }));
  const config = await (await worker.fetch(request('/api/config'), makeEnv(kv, { ENCRYPTION_KEY: randomBytes(32).toString('base64url') }))).json();
  assert.equal(config.encryptionReady, false);
});

test('config and health endpoints report missing bindings and KV failures', async () => {
  const absent = makeEnv(null);
  assert.equal((await worker.fetch(request('/api/config'), absent)).status, 200);
  assert.equal((await (await worker.fetch(request('/api/config'), absent)).json()).firstRun, false);
  assert.equal((await worker.fetch(request('/api/health'), absent)).status, 503);
  const broken = { ...new MemoryKV(), async get() { throw new Error('simulated KV outage'); } };
  const health = await worker.fetch(request('/api/health'), makeEnv(broken));
  assert.equal(health.status, 503);
  assert.equal((await health.json()).code, 'KV_ACCESS_ERROR');
  const ok = await worker.fetch(request('/api/health'), makeEnv(new MemoryKV()));
  assert.equal(ok.status, 200);
});

test('registration validates input, duplicate usernames and optional open registration', async () => {
  const kv = new MemoryKV(), env = makeEnv(kv, { ENCRYPTION_KEY: randomBytes(32).toString('base64url'), ALLOW_REGISTRATION: 'true' });
  const badUser = await worker.fetch(request('/api/register','POST',registrationBody('ab','long-secure-password')),env);
  assert.equal(badUser.status,400);
  const mismatch = await worker.fetch(request('/api/register','POST',{username:'good-user',password:'long-secure-password',passwordConfirm:'different-password'}),env);
  assert.equal(mismatch.status,400);
  const first = await worker.fetch(request('/api/register','POST',registrationBody('good-user','long-secure-password')),env);
  assert.equal(first.status,200);
  const duplicate = await worker.fetch(request('/api/register','POST',registrationBody('good-user','long-secure-password')),env);
  assert.equal(duplicate.status,409);
  const second = await worker.fetch(request('/api/register','POST',registrationBody('another-user','long-secure-password')),env);
  assert.equal(second.status,200);
  const duplicateRace=await Promise.all([1,2].map(()=>worker.fetch(request('/api/register','POST',registrationBody('race-user','long-secure-password')),env)));
  assert.deepEqual(duplicateRace.map(response=>response.status).sort(),[200,409]);
});

test('registration and login rate limits, malformed JSON, and unknown API paths are handled', async () => {
  const kv = new MemoryKV(), env = makeEnv(kv, { ENCRYPTION_KEY: randomBytes(32).toString('base64url') });
  const badJson = await worker.fetch(new Request('https://auth.test/api/register',{method:'POST',headers:{'content-type':'application/json'},body:'not-json'}),env);
  assert.equal(badJson.status,400);
  for (let i=1;i<10;i++) assert.equal((await worker.fetch(request('/api/register','POST',{}),env)).status,400);
  assert.equal((await worker.fetch(request('/api/register','POST',{}),env)).status,429);
  const loginEnv = makeEnv(new MemoryKV(), { ENCRYPTION_KEY: randomBytes(32).toString('base64url') });
  for (let i=0;i<10;i++) assert.equal((await worker.fetch(request('/api/login','POST',{username:'missing-user',password:'long-secure-password'}),loginEnv)).status,401);
  assert.equal((await worker.fetch(request('/api/login','POST',{username:'missing-user',password:'long-secure-password'}),loginEnv)).status,429);
  const unknown = await worker.fetch(request('/api/does-not-exist'),loginEnv);
  assert.equal(unknown.status,401);
  const fallback = await worker.fetch(request('/asset.css'),{...loginEnv,ASSETS:{fetch:()=>new Response('asset')}});
  assert.equal(await fallback.text(),'asset');
});

test('storage settings and transfer endpoints enforce authentication and validate payloads', async t => {
  const originalFetch=globalThis.fetch;t.after(()=>{globalThis.fetch=originalFetch});
  const kv = new MemoryKV(), env = makeEnv(kv, { ENCRYPTION_KEY: randomBytes(32).toString('base64url') });
  await worker.fetch(request('/api/register','POST',registrationBody('storage-owner','long-secure-password')),env);
  const login=await worker.fetch(request('/api/login','POST',{username:'storage-owner',password:'long-secure-password'}),env),cookie=login.headers.get('set-cookie').split(';')[0];
  assert.equal((await worker.fetch(request('/api/storage/settings'),env)).status,401);
  assert.equal((await worker.fetch(request('/api/storage/transfer','POST',{action:'test',source:{type:'telegram'}},{cookie}),env)).status,400);
  assert.equal((await (await worker.fetch(request('/api/storage/settings','GET',undefined,{cookie}),env)).json()).settings,null);
  const invalidSettings=await worker.fetch(request('/api/storage/settings','PUT',{destinations:[],backupPassword:'short',enabled:true},{cookie}),env);
  assert.equal(invalidSettings.status,400);
  const saveSettings=await worker.fetch(request('/api/storage/settings','PUT',{destinations:[],backupPassword:'long-secure-password',enabled:true},{cookie}),env);
  assert.equal(saveSettings.status,200);
  const saved=await worker.fetch(request('/api/storage/settings','GET',undefined,{cookie}),env);
  assert.equal((await saved.json()).settings.backupPassword,'long-secure-password');
  globalThis.fetch=async()=>Response.json({ok:true,result:{id:123}});
  const source={id:'tg',name:'Telegram',type:'telegram',botToken:`123456:${'A'.repeat(30)}`,chatId:'123'};
  const transferred=await worker.fetch(request('/api/storage/transfer','POST',{action:'test',source},{cookie}),env);
  assert.equal(transferred.status,200);
  assert.equal((await transferred.json()).ok,true);
  assert.equal((await worker.fetch(request('/api/storage/settings','DELETE',undefined,{cookie}),env)).status,200);
});

test('WebDAV URL validation blocks private targets and accepts a valid public hostname', async () => {
  const kv=new MemoryKV(),env=makeEnv(kv,{ENCRYPTION_KEY:randomBytes(32).toString('base64url')});
  const registration=await worker.fetch(request('/api/register','POST',registrationBody('url-owner','long-secure-password')),env),cookie=registration.headers.get('set-cookie').split(';')[0];
  const invalidUrls=['http://dav.example.com','https://localhost/','https://localhost./','https://localhost../','https://foo.local/','https://10.1.2.3/','https://127.0.0.1/','https://172.16.0.2/','https://192.168.1.2/','https://100.64.0.1/','https://198.18.0.1/','https://[::1]/','https://dav.example.com/?x=1','https://user:pass@dav.example.com/'];
  for (let i=0;i<invalidUrls.length;i++) {
    const source={id:`bad-${i}`,name:'Invalid',type:'webdav',url:invalidUrls[i],username:'u',password:'p'};
    assert.equal((await worker.fetch(request('/api/storage/settings','PUT',{destinations:[source],backupPassword:'long-secure-password'},{cookie}),env)).status,400,invalidUrls[i]);
  }
  const valid={id:'public',name:'Public DAV',type:'webdav',url:'https://dav.public-host.testdomain.com/path',username:'u',password:'p'};
  assert.equal((await worker.fetch(request('/api/storage/settings','PUT',{destinations:[valid],backupPassword:'long-secure-password'},{cookie}),env)).status,200);
});

test('storage transfer persists Telegram remote references and returns correct route errors', async t => {
  const originalFetch=globalThis.fetch;t.after(()=>{globalThis.fetch=originalFetch});
  const kv=new MemoryKV(),env=makeEnv(kv,{ENCRYPTION_KEY:randomBytes(32).toString('base64url')});
  const registered=await worker.fetch(request('/api/register','POST',registrationBody('transfer-owner','long-secure-password')),env),cookie=registered.headers.get('set-cookie').split(';')[0];
  const source={id:'tg-id',name:'Telegram',type:'telegram',botToken:`123456:${'A'.repeat(30)}`,chatId:'123'};
  const settings={destinations:[source],backupPassword:'long-secure-password',enabled:true};
  await worker.fetch(request('/api/storage/settings','PUT',settings,{cookie}),env);
  assert.equal((await worker.fetch(request('/api/storage/transfer','POST',{action:'backup',source},{cookie}),env)).status,400);
  assert.equal((await worker.fetch(request('/api/storage/transfer','POST',{action:'unknown',source},{cookie}),env)).status,400);
  globalThis.fetch=async()=>Response.json({ok:true,result:{message_id:9,chat:{id:123},document:{file_id:'saved-file'}}});
  const uploaded=await worker.fetch(request('/api/storage/transfer','POST',{action:'backup',source,blob:{format:'tw-au-backup-v1',data:'ciphertext'}},{cookie}),env);
  assert.equal(uploaded.status,200);
  const stored=(await (await worker.fetch(request('/api/storage/settings','GET',undefined,{cookie}),env)).json()).settings;
  assert.equal(stored.destinations[0].remoteRef.fileId,'saved-file');
  const badSource=await worker.fetch(request('/api/storage/transfer','POST',{action:'test',source:{...source,botToken:'invalid'}},{cookie}),env);
  assert.equal(badSource.status,400);
  globalThis.fetch=async()=>{throw new Error('simulated upstream failure')};
  const failed=await worker.fetch(request('/api/storage/transfer','POST',{action:'test',source},{cookie}),env);
  assert.equal(failed.status,502);
  assert.equal((await worker.fetch(request('/api/storage/settings','PATCH',{}, {cookie}),env)).status,405);
  assert.equal((await worker.fetch(request('/api/private-route','GET',undefined,{cookie}),env)).status,404);
});
