import { createServer } from 'node:http';
import { mkdir, readFile, readdir, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { homedir } from 'node:os';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { resolveClientIp } from './client-ip.js';
import worker from './worker.js';

async function loadLocalEnvironment() {
  const paths = process.env.TW_AU_ENV_FILE
    ? [resolve(process.env.TW_AU_ENV_FILE)]
    : [resolve(dirname(fileURLToPath(import.meta.url)), '.tw-au.env'), resolve(process.env.XDG_CONFIG_HOME || resolve(process.env.HOME || homedir(), '.config'), 'tw-au.env')];
  const allowed = new Set(['HOST','PORT','DATA_DIR','ENCRYPTION_KEY','INITIAL_ADMIN_USERNAME','INITIAL_ADMIN_TOKEN','SESSION_DAYS','ALLOW_REGISTRATION','TRUST_PROXY_IPS']);
  for (const configPath of paths) {
    let contents;
    try { contents = await readFile(configPath, 'utf8'); }
    catch (error) { if (error.code === 'ENOENT') continue; throw error; }
    for (const line of contents.split(/\r?\n/)) {
      const match = line.match(/^\s*([A-Z][A-Z0-9_]*)\s*=\s*(.*?)\s*$/);
      if (!match || !allowed.has(match[1]) || process.env[match[1]] !== undefined) continue;
      let value = match[2];
      if (value.length >= 2 && ((value[0] === '"' && value.at(-1) === '"') || (value[0] === "'" && value.at(-1) === "'"))) value = value.slice(1, -1);
      process.env[match[1]] = value;
    }
  }
}
await loadLocalEnvironment();

const port = Number(process.env.PORT || 8100);
const host = process.env.HOST || '0.0.0.0';
const dataDir = resolve(process.env.DATA_DIR || './data/kv');
const appDir = dirname(fileURLToPath(import.meta.url));
const indexFile = resolve(appDir, 'index.html');
const idleSessionFile = resolve(appDir, 'idle-session.js');


class FileKV {
  pathFor(key) {
    const encoded = Buffer.from(String(key), 'utf8').toString('base64url');
    return resolve(dataDir, `${encoded}.json`);
  }
  async get(key, type) {
    let value;
    try { value = await readFile(this.pathFor(key), 'utf8'); }
    catch (err) { if (err.code === 'ENOENT') return null; throw err; }
    let parsed;try{parsed=JSON.parse(value)}catch{}
    if(parsed?.__fileKvTtl===true){if(Date.now()>=parsed.expiresAt){await unlink(this.pathFor(key)).catch(()=>{});return null}value=parsed.value}
    return type === 'json' ? JSON.parse(value) : value;
  }
  async put(key, value, options = {}) {
    const path = this.pathFor(key);
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    const temp = `${path}.${process.pid}.${crypto.randomUUID()}.tmp`;
    const stored=options.expirationTtl?JSON.stringify({__fileKvTtl:true,expiresAt:Date.now()+options.expirationTtl*1000,value:String(value)}):String(value);
    await writeFile(temp, stored, { encoding: 'utf8', mode: 0o600 });
    await rename(temp, path);
  }
  async delete(key) {
    const path = this.pathFor(key);
    try { await unlink(path); }
    catch (err) { if (err.code !== 'ENOENT') throw err; }
  }
  async list({ prefix = '', limit = 1000 } = {}) {
    const files = await readdir(dataDir);
    const keys = [];
    for (const file of files) {
      if (!file.endsWith('.json')) continue;
      let name;try{name=Buffer.from(file.slice(0,-5),'base64url').toString('utf8')}catch{continue}
      if (name.startsWith(prefix)) keys.push({ name });
      if (keys.length >= limit) break;
    }
    return { keys, list_complete: true, cursor: undefined };
  }
}

const kv = new FileKV();
const env = {
  AUTH_KV: kv,
  ENCRYPTION_KEY: process.env.ENCRYPTION_KEY,
  INITIAL_ADMIN_USERNAME: process.env.INITIAL_ADMIN_USERNAME,
  INITIAL_ADMIN_TOKEN: process.env.INITIAL_ADMIN_TOKEN,
  SESSION_DAYS: process.env.SESSION_DAYS || '7',
  ALLOW_REGISTRATION: process.env.ALLOW_REGISTRATION || 'false',
  ASSETS: {
    async fetch(request) {
      const url = new URL(request.url);
      if (request.method !== 'GET' && request.method !== 'HEAD') return new Response('Method Not Allowed', { status: 405 });
      const isIdleSessionModule = url.pathname === '/idle-session.js';
      if (!isIdleSessionModule && url.pathname !== '/' && url.pathname !== '/index.html') return new Response('Not Found', { status: 404 });
      const asset = await readFile(isIdleSessionModule ? idleSessionFile : indexFile);
      return new Response(request.method === 'HEAD' ? null : asset, {
        headers: { 'content-type': isIdleSessionModule ? 'text/javascript; charset=utf-8' : 'text/html; charset=utf-8', 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'x-frame-options': 'DENY' },
      });
    },
  },
};

async function readRequestBody(req, limit = 1024 * 1024) {
  const chunks = []; let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw Object.assign(new Error('Request body too large'), { status: 413 });
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

const server = createServer(async (incoming, outgoing) => {
  try {
    const headers = new Headers();
    for (const [name, value] of Object.entries(incoming.headers)) {
      if (Array.isArray(value)) value.forEach(v => headers.append(name, v));
      else if (value !== undefined) headers.set(name, value);
    }
    const remoteIp=resolveClientIp(incoming.socket.remoteAddress,incoming.headers['x-forwarded-for'],process.env.TRUST_PROXY_IPS);
    headers.set('x-auth-client-ip', remoteIp);
    headers.set('cf-connecting-ip', remoteIp);
    const method = incoming.method || 'GET';
    const body = method === 'GET' || method === 'HEAD' ? undefined : await readRequestBody(incoming);
    const request = new Request(new URL(incoming.url || '/', 'http://localhost'), { method, headers, body });
    const response = await worker.fetch(request, env);
    const outHeaders = {};
    response.headers.forEach((value, key) => { outHeaders[key] = value; });
    if (typeof response.headers.getSetCookie === 'function') outHeaders['set-cookie'] = response.headers.getSetCookie();
    outgoing.writeHead(response.status, outHeaders);
    if (method === 'HEAD' || !response.body) return outgoing.end();
    Readable.fromWeb(response.body).pipe(outgoing);
  } catch (err) {
    console.error('Node adapter request error:', err);
    if (!outgoing.headersSent) outgoing.writeHead(err.status || 500, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    outgoing.end(JSON.stringify({ error: err.status === 413 ? '请求内容过大。' : '服务暂时不可用。' }));
  }
});

await mkdir(dataDir, { recursive: true, mode: 0o700 });
server.listen(port, host, () => console.log(`Authenticator listening on http://${host}:${port}; KV files: ${dataDir}`));
