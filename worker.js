const enc = new TextEncoder();
const json = (obj, status=200, headers={}) => new Response(JSON.stringify(obj), {status, headers:{'content-type':'application/json; charset=utf-8','cache-control':'no-store',...headers}});
const b64 = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
const unb64 = s => Uint8Array.from(atob(s.replace(/-/g,'+').replace(/_/g,'/')), c=>c.charCodeAt(0));
const random = n => {const a=new Uint8Array(n);crypto.getRandomValues(a);return a};
const constantEqual=(a,b)=>{let x=a.length^b.length;for(let i=0;i<Math.max(a.length,b.length);i++)x|=(a[i%a.length]||0)^(b[i%b.length]||0);return x===0};
const validUser = s => typeof s==='string' && /^[\p{L}\p{N}_.@-]{3,64}$/u.test(s);
const PASSWORD_HASH_ITERATIONS=100000;
async function derive(password,salt,iterations=PASSWORD_HASH_ITERATIONS){const key=await crypto.subtle.importKey('raw',enc.encode(password),'PBKDF2',false,['deriveBits']);return b64(await crypto.subtle.deriveBits({name:'PBKDF2',salt,iterations,hash:'SHA-256'},key,256))}
const userKey=u=>'user:'+u.toLowerCase();
let cachedEncryptionKey;
async function encryptionKey(env){
  if(env.ENCRYPTION_KEY)return unb64(env.ENCRYPTION_KEY);
  if(cachedEncryptionKey)return cachedEncryptionKey;
  const stored=await env.AUTH_KV.get('system:encryption-key');
  if(stored){cachedEncryptionKey=unb64(stored);return cachedEncryptionKey;}
  // Generated on first use and retained in KV. KV offers no atomic create, so deploy/setup should be single-writer.
  const generated=random(32), encoded=b64(generated);
  await env.AUTH_KV.put('system:encryption-key',encoded);
  cachedEncryptionKey=generated;
  return generated;
}
async function seal(env, value){const key=await crypto.subtle.importKey('raw',await encryptionKey(env),'AES-GCM',false,['encrypt']);const iv=random(12),cipher=await crypto.subtle.encrypt({name:'AES-GCM',iv},key,enc.encode(JSON.stringify(value)));return {iv:b64(iv),data:b64(cipher)}}
async function unseal(env, value){const key=await crypto.subtle.importKey('raw',await encryptionKey(env),'AES-GCM',false,['decrypt']);const raw=await crypto.subtle.decrypt({name:'AES-GCM',iv:unb64(value.iv)},key,unb64(value.data));return JSON.parse(new TextDecoder().decode(raw))}
function cookie(req){return (req.headers.get('Cookie')||'').split(';').map(x=>x.trim()).find(x=>x.startsWith('sid='))?.slice(4)}
async function signingKey(env){const raw=await encryptionKey(env),base=await crypto.subtle.importKey('raw',raw,'HKDF',false,['deriveKey']);return crypto.subtle.deriveKey({name:'HKDF',hash:'SHA-256',salt:new Uint8Array(0),info:enc.encode('local-authenticator/session-signing/v1')},base,{name:'HMAC',hash:'SHA-256',length:256},false,['sign','verify'])}
async function sessionToken(username,exp,env){const payload=b64(enc.encode(JSON.stringify({username,exp}))),key=await signingKey(env),sig=await crypto.subtle.sign('HMAC',key,enc.encode(payload));return payload+'.'+b64(sig)}
async function session(req,env){const token=cookie(req);if(!token)return null;try{const [payload,sig,...extra]=token.split('.');if(!payload||!sig||extra.length)return null;const key=await signingKey(env);if(!await crypto.subtle.verify('HMAC',key,unb64(sig),enc.encode(payload)))return null;const data=JSON.parse(new TextDecoder().decode(unb64(payload)));if(!validUser(data.username)||!Number.isFinite(data.exp)||data.exp<Date.now())return null;return data}catch{return null}}
const secureCookie=(token,max)=>`sid=${token}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=${max}`;
async function route(req,env){const url=new URL(req.url),path=url.pathname,method=req.method;
 if(path==='/api/time'&&method==='GET')return json({now:Date.now()});
 if(path==='/api/health'&&method==='GET'){
  if(!env.AUTH_KV)return json({ok:false,worker:'ok',kv:'missing',code:'KV_BINDING_MISSING'},503);
  try{await env.AUTH_KV.get('system:health');return json({ok:true,worker:'ok',kv:'ok'})}
  catch(err){console.error('health KV check failed',err);return json({ok:false,worker:'ok',kv:'error',code:'KV_ACCESS_ERROR'},503)}
 }
 if(path.startsWith('/api/')&&!env.AUTH_KV)return json({error:'KV binding AUTH_KV 未加载。请确认 Pages 绑定并重新部署。',code:'KV_BINDING_MISSING'},503);
 if(path==='/api/register'&&method==='POST'){
  let stage='request';
  try{
   const {username,password}=await req.json();
   if(!validUser(username)||typeof password!=='string'||password.length<12||password.length>256)return json({error:'用户名至少 3 位；密码须为 12 至 256 个字符。'},400);
   const key=userKey(username);stage='user_lookup';
   if(await env.AUTH_KV.get(key))return json({error:'该用户名已注册。'},409);
   stage='password_hash';const salt=random(16),iterations=PASSWORD_HASH_ITERATIONS,hash=await derive(password,salt,iterations);
   stage='user_save';await env.AUTH_KV.put(key,JSON.stringify({salt:b64(salt),hash,iterations,created:Date.now()}));
   stage='session_create';return await login(username,env);
  }catch(err){console.error('registration failed at '+stage,err);const detail=stage==='password_hash'&&err?.name?'_'+String(err.name).replace(/[^A-Za-z]/g,'').toUpperCase():'';return json({error:'注册步骤失败，请将错误代码提供给维护者。',code:'REGISTER_'+stage.toUpperCase()+detail},500)}
 }
 if(path==='/api/login'&&method==='POST'){
  const {username,password}=await req.json();if(typeof username!=='string'||typeof password!=='string')return json({error:'请输入用户名和密码。'},400);
  const record=await env.AUTH_KV.get(userKey(username),'json');if(!record||!constantEqual(unb64(record.hash),unb64(await derive(password,unb64(record.salt),record.iterations||310000))))return json({error:'用户名或密码错误。'},401);
  return login(username,env);
 }
 if(path==='/api/logout'&&method==='POST'){return json({ok:true},200,{'set-cookie':secureCookie('',0)});}
 if(path==='/api/me'&&method==='GET'){const s=await session(req,env);return s?json({username:s.username}):json({error:'请先登录。'},401)}
 if(path.startsWith('/api/')){
  const s=await session(req,env);if(!s)return json({error:'登录已失效，请重新登录。'},401);
  const key='accounts:'+s.username;
  if(path==='/api/accounts'&&method==='GET'){const encrypted=await env.AUTH_KV.get(key,'json');return json({accounts:encrypted?await unseal(env,encrypted):[]})}
  if(path==='/api/accounts'&&method==='PUT'){
   const {accounts}=await req.json();if(!Array.isArray(accounts)||accounts.length>100)return json({error:'账户数据格式不正确（最多 100 个）。'},400);
   for(const a of accounts)if(!a||typeof a.issuer!=='string'||typeof a.account!=='string'||typeof a.secret!=='string'||!/^[A-Z2-7]+=*$/i.test(a.secret)||a.secret.length>256)return json({error:'账户内容无效。'},400);
   await env.AUTH_KV.put(key,JSON.stringify(await seal(env,accounts)));return json({ok:true});
  }
  return json({error:'找不到此接口。'},404)
 }
 return env.ASSETS.fetch(req);
}
async function login(username,env){const days=Math.min(30,Math.max(1,Number(env.SESSION_DAYS)||7)),exp=Date.now()+days*864e5,normalized=username.toLowerCase(),token=await sessionToken(normalized,exp,env);return json({username:normalized},200,{'set-cookie':secureCookie(token,days*86400)});}
export default {fetch(req,env){return route(req,env).catch(err=>{console.error(err);return json({error:'服务暂时不可用。'},500)})}};
