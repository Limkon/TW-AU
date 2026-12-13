import { testStorageSource, transferStorageSource, validateStorageSource } from './storage-providers.js';
const enc = new TextEncoder();
const json = (obj, status=200, headers={}) => new Response(JSON.stringify(obj), {status, headers:{'content-type':'application/json; charset=utf-8','cache-control':'no-store',...headers}});
async function readJson(req,limit=1024*1024){const declared=Number(req.headers.get('content-length')||0);if(declared>limit)throw Object.assign(new Error('Request body too large'),{status:413});const reader=req.body?.getReader();if(!reader)throw new Error('Missing request body');const chunks=[];let size=0;while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>limit){await reader.cancel().catch(()=>{});throw Object.assign(new Error('Request body too large'),{status:413})}chunks.push(value)}const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength}return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes))}
const invalidJsonResponse=err=>json({error:err?.status===413?'请求内容过大。':'请求内容不是有效 JSON。'},err?.status||400);
const b64 = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
const unb64 = s => Uint8Array.from(atob(s.replace(/-/g,'+').replace(/_/g,'/')), c=>c.charCodeAt(0));
const random = n => {const a=new Uint8Array(n);crypto.getRandomValues(a);return a};
const constantEqual=(a,b)=>{let x=a.length^b.length;for(let i=0;i<Math.max(a.length,b.length);i++)x|=(a[i%a.length]||0)^(b[i%b.length]||0);return x===0};
const validUser = s => typeof s==='string' && /^[\p{L}\p{N}_.@-]{3,64}$/u.test(s);
const sameAccount=(a,b)=>a&&b&&a.issuer===b.issuer&&a.account===b.account&&a.secret===b.secret;
const validAccount=a=>a&&typeof a.issuer==='string'&&a.issuer.length<=80&&typeof a.account==='string'&&a.account.length<=120&&typeof a.secret==='string'&&a.secret.length>=16&&a.secret.length<=256&&/^[A-Z2-7]+=*$/i.test(a.secret)&&Number.isInteger(a.digits??6)&&(a.digits??6)>=6&&(a.digits??6)<=10&&Number.isInteger(a.period??30)&&(a.period??30)>=1&&(a.period??30)<=300;
function removesAccounts(previous,next){const remaining=next.slice();for(const old of previous){const index=remaining.findIndex(item=>sameAccount(old,item));if(index<0)return true;remaining.splice(index,1)}return false}
async function firstRun(env){if(await env.AUTH_KV.get('system:owner'))return false;const existing=await env.AUTH_KV.list({prefix:'user:',limit:1});return !existing?.keys?.length}
let bootstrapRegistrationTail=Promise.resolve();
async function lockBootstrapRegistration(){const previous=bootstrapRegistrationTail;let release;bootstrapRegistrationTail=new Promise(resolve=>{release=resolve});await previous;return release}
const PASSWORD_HASH_ITERATIONS=100000;
async function derive(password,salt,iterations=PASSWORD_HASH_ITERATIONS){const key=await crypto.subtle.importKey('raw',enc.encode(password),'PBKDF2',false,['deriveBits']);return b64(await crypto.subtle.deriveBits({name:'PBKDF2',salt,iterations,hash:'SHA-256'},key,256))}
const userKey=u=>'user:'+u.toLowerCase();
const isPrivateWebDavTarget = hostname => {
 const host=hostname.toLowerCase().replace(/^\[|\]$/g,'');
 if(host==='localhost'||host.endsWith('.localhost')||host.endsWith('.local')||host.endsWith('.internal')||host.endsWith('.test')||host.endsWith('.invalid')||host.endsWith('.example')||!host.includes('.'))return true;
 if(host.includes(':'))return true; // IPv6 literals are denied; DNS names remain supported.
 if(/^\d+(?:\.\d+){3}$/.test(host)){
  const p=host.split('.').map(Number);if(p.some(n=>n>255))return true;
  const [a,b,c]=p;
  return a===0||a===10||a===127||a>=224||(a===100&&b>=64&&b<=127)||(a===169&&b===254)||(a===172&&b>=16&&b<=31)||(a===192&&(b===168||b===0||b===2))||(a===198&&(b===18||b===19||b===51))||(a===203&&b===0&&c===113);
 }
 return false;
};
function validWebDavUrl(value){try{const target=new URL(value);return target.protocol==='https:'&&!target.username&&!target.password&&!target.search&&!target.hash&&!isPrivateWebDavTarget(target.hostname)?target:null}catch{return null}}
let cachedEncryptionKey,encryptionKeyPromise;
async function encryptionKey(env){
  if(cachedEncryptionKey&&!env.ENCRYPTION_KEY)return cachedEncryptionKey;
  if(env.ENCRYPTION_KEY){const configured=unb64(env.ENCRYPTION_KEY);if(configured.length!==32)throw new Error('ENCRYPTION_KEY must decode to 32 bytes');if(cachedEncryptionKey&&constantEqual(cachedEncryptionKey,configured))return configured;const fingerprint=b64(await crypto.subtle.digest('SHA-256',configured)),marker=await env.AUTH_KV.get('system:encryption-key-fingerprint'),stored=await env.AUTH_KV.get('system:encryption-key');if(marker&&marker!==fingerprint)throw new Error('ENCRYPTION_KEY fingerprint changed; refusing to invalidate encrypted data');if(stored){const existing=unb64(stored);if(existing.length!==32||!constantEqual(existing,configured))throw new Error('ENCRYPTION_KEY does not match the existing stored key; refusing to invalidate encrypted data');}if(!marker)await env.AUTH_KV.put('system:encryption-key-fingerprint',fingerprint);cachedEncryptionKey=configured;return configured}
  if(cachedEncryptionKey)return cachedEncryptionKey;
  if(!encryptionKeyPromise)encryptionKeyPromise=(async()=>{const stored=await env.AUTH_KV.get('system:encryption-key');if(!stored)throw new Error('ENCRYPTION_KEY_REQUIRED');const existing=unb64(stored);if(existing.length!==32)throw new Error('Stored encryption key must be 32 bytes');const marker=await env.AUTH_KV.get('system:encryption-key-fingerprint'),fingerprint=b64(await crypto.subtle.digest('SHA-256',existing));if(marker&&marker!==fingerprint)throw new Error('Stored encryption key fingerprint mismatch');return existing})();
  try{cachedEncryptionKey=await encryptionKeyPromise;return cachedEncryptionKey}catch(err){encryptionKeyPromise=null;throw err}
}
async function seal(env, value){const key=await crypto.subtle.importKey('raw',await encryptionKey(env),'AES-GCM',false,['encrypt']);const iv=random(12),cipher=await crypto.subtle.encrypt({name:'AES-GCM',iv},key,enc.encode(JSON.stringify(value)));return {iv:b64(iv),data:b64(cipher)}}
async function unseal(env, value){const key=await crypto.subtle.importKey('raw',await encryptionKey(env),'AES-GCM',false,['decrypt']);const raw=await crypto.subtle.decrypt({name:'AES-GCM',iv:unb64(value.iv)},key,unb64(value.data));return JSON.parse(new TextDecoder().decode(raw))}
function cookie(req){return (req.headers.get('Cookie')||'').split(';').map(x=>x.trim()).find(x=>x.startsWith('sid='))?.slice(4)}
async function loginLimitKey(req){const ip=req.headers.get('CF-Connecting-IP')||req.headers.get('x-auth-client-ip')||'unknown';return 'login-limit:'+b64(await crypto.subtle.digest('SHA-256',enc.encode(ip)))}
async function registrationLimitKey(req){return 'registration-limit:'+((await loginLimitKey(req)).slice('login-limit:'.length))}
async function rateLimitForKey(key,env){const record=await env.AUTH_KV.get(key,'json'),now=Date.now();if(!record||now-record.start>=900000)return {key,limited:false};return {key,limited:record.count>=10,wait:Math.max(1,Math.ceil((900000-(now-record.start))/1000))}}
async function loginRateLimited(req,env){return rateLimitForKey(await loginLimitKey(req),env)}
async function registrationRateLimited(req,env){return rateLimitForKey(await registrationLimitKey(req),env)}
async function recordLoginFailure(key,env){const now=Date.now(),record=await env.AUTH_KV.get(key,'json');const next=!record||now-record.start>=900000?{start:now,count:1}:{...record,count:record.count+1};await env.AUTH_KV.put(key,JSON.stringify(next),{expirationTtl:900})}
async function signingKey(env){const raw=await encryptionKey(env),base=await crypto.subtle.importKey('raw',raw,'HKDF',false,['deriveKey']);return crypto.subtle.deriveKey({name:'HKDF',hash:'SHA-256',salt:new Uint8Array(0),info:enc.encode('local-authenticator/session-signing/v1')},base,{name:'HMAC',hash:'SHA-256',length:256},false,['sign','verify'])}
async function sessionToken(username,exp,env){const payload=b64(enc.encode(JSON.stringify({username,exp}))),key=await signingKey(env),sig=await crypto.subtle.sign('HMAC',key,enc.encode(payload));return payload+'.'+b64(sig)}
async function session(req,env){const token=cookie(req);if(!token)return null;try{const [payload,sig,...extra]=token.split('.');if(!payload||!sig||extra.length)return null;const key=await signingKey(env);if(!await crypto.subtle.verify('HMAC',key,unb64(sig),enc.encode(payload)))return null;const data=JSON.parse(new TextDecoder().decode(unb64(payload)));if(!validUser(data.username)||!Number.isFinite(data.exp)||data.exp<Date.now())return null;return data}catch{return null}}
const secureCookie=(token,max)=>`sid=${token}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=${max}`;
async function route(req,env){const url=new URL(req.url),path=url.pathname,method=req.method;
 if(path==='/api/time'&&method==='GET')return json({now:Date.now()});
 if(path==='/api/config'&&method==='GET'){if(!env.AUTH_KV)return json({allowRegistration:false,firstRun:false,encryptionReady:false,bootstrapReady:false});const isFirstRun=await firstRun(env),registrationEnabled=String(env.ALLOW_REGISTRATION).toLowerCase()==='true',bootstrapReady=true;let encryptionReady=false;try{await encryptionKey(env);encryptionReady=true}catch{}return json({allowRegistration:encryptionReady&&(registrationEnabled||(isFirstRun&&bootstrapReady)),firstRun:isFirstRun,firstRunReady:isFirstRun&&bootstrapReady&&encryptionReady,encryptionReady,bootstrapReady,initialAdminUsername:isFirstRun?env.INITIAL_ADMIN_USERNAME||'':''})}
 if(path==='/api/health'&&method==='GET'){
  if(!env.AUTH_KV)return json({ok:false,worker:'ok',kv:'missing',code:'KV_BINDING_MISSING'},503);
  try{await env.AUTH_KV.get('system:health');return json({ok:true,worker:'ok',kv:'ok'})}
  catch(err){console.error('health KV check failed',err);return json({ok:false,worker:'ok',kv:'error',code:'KV_ACCESS_ERROR'},503)}
 }
 if(path.startsWith('/api/')&&!env.AUTH_KV)return json({error:'KV binding AUTH_KV 未加载。请确认 Pages 绑定并重新部署。',code:'KV_BINDING_MISSING'},503);
 if(path.startsWith('/api/')&&!['/api/time','/api/config','/api/health'].includes(path)){try{await encryptionKey(env)}catch{return json({error:'缺少有效的 ENCRYPTION_KEY；请在部署环境配置 32 字节密钥，并确认其与已有存储密钥一致。',code:'ENCRYPTION_KEY_REQUIRED'},503)}}
 if(path==='/api/register'&&method==='POST'){
  let initialSetup=false,releaseBootstrap;try{initialSetup=await firstRun(env);if(initialSetup){releaseBootstrap=await lockBootstrapRegistration();initialSetup=await firstRun(env)}}catch(err){releaseBootstrap?.();console.error('initial setup check failed',err);return json({error:'无法检查首次设置状态。',code:'INITIAL_SETUP_CHECK_FAILED'},500)}
  try{
  if(String(env.ALLOW_REGISTRATION).toLowerCase()!=='true'&&!initialSetup)return json({error:'当前已关闭注册，请联系管理员开启。',code:'REGISTRATION_CLOSED'},403);
  const registrationLimit=await registrationRateLimited(req,env);if(registrationLimit.limited)return json({error:'注册尝试过多，请稍后重试。',code:'REGISTRATION_RATE_LIMITED'},429,{'retry-after':String(registrationLimit.wait)});await recordLoginFailure(registrationLimit.key,env);
  let stage='request';
  try{
   let input;try{input=await readJson(req)}catch(err){return invalidJsonResponse(err)}
   const {username,password,passwordConfirm}=input||{};
   if(!validUser(username)||typeof password!=='string'||password.length<12||password.length>256)return json({error:'用户名至少 3 位；密码须为 12 至 256 个字符。'},400);
   if(passwordConfirm!==password)return json({error:'两次输入的密码不一致。',code:'PASSWORD_CONFIRM_MISMATCH'},400);
   const key=userKey(username);stage='user_lookup';
   if(await env.AUTH_KV.get(key))return json({error:'该用户名已注册。'},409);
   stage='password_hash';const salt=random(16),iterations=PASSWORD_HASH_ITERATIONS,hash=await derive(password,salt,iterations);
   stage='user_save';await env.AUTH_KV.put(key,JSON.stringify({salt:b64(salt),hash,iterations,created:Date.now()}));
   if(initialSetup){stage='owner_mark';await env.AUTH_KV.put('system:owner',username.toLowerCase())}
   stage='session_create';return await login(username,env);
  }catch(err){console.error('registration failed at '+stage,err);const detail=stage==='password_hash'&&err?.name?'_'+String(err.name).replace(/[^A-Za-z]/g,'').toUpperCase():'';return json({error:'注册步骤失败，请将错误代码提供给维护者。',code:'REGISTER_'+stage.toUpperCase()+detail},500)}
  }finally{releaseBootstrap?.()}
 }
 if(path==='/api/login'&&method==='POST'){
  let input;try{input=await readJson(req)}catch(err){return invalidJsonResponse(err)}
  const {username,password}=input||{};if(!validUser(username)||typeof password!=='string'||password.length<12||password.length>256)return json({error:'请输入有效用户名和 12 至 256 个字符的密码。'},400);
  const limit=await loginRateLimited(req,env);if(limit.limited)return json({error:'登录尝试过多，请稍后重试。',code:'LOGIN_RATE_LIMITED'},429,{'retry-after':String(limit.wait)});
  const record=await env.AUTH_KV.get(userKey(username),'json');let passwordMatches=false;if(record&&typeof record.salt==='string'&&typeof record.hash==='string'){try{const salt=unb64(record.salt),hash=unb64(record.hash),iterations=record.iterations??310000;if(salt.length===16&&hash.length===32&&Number.isInteger(iterations)&&iterations>=100000&&iterations<=1000000)passwordMatches=constantEqual(hash,unb64(await derive(password,salt,iterations)))}catch{passwordMatches=false}}if(!passwordMatches){await recordLoginFailure(limit.key,env);return json({error:'用户名或密码错误。'},401)}
  await env.AUTH_KV.delete(limit.key);return login(username,env);
 }
 if((path==='/api/storage/transfer'||path==='/api/webdav/backup'||path==='/api/webdav/restore')&&method==='POST'){
  const s=await session(req,env);if(!s)return json({error:'登录已失效，请重新登录。'},401);
  let input;try{input=await readJson(req)}catch(err){return invalidJsonResponse(err)}
  const action=path==='/api/webdav/restore'?'restore':path==='/api/webdav/backup'?'backup':input.action;
  let source=input.source;
  if(!source&&typeof input.url==='string')source={id:'legacy',name:'WebDAV',type:'webdav',url:input.url,username:input.username,password:input.password};
  if(!source||!['backup','restore','test'].includes(action))return json({error:'存储源请求无效。'},400);
  if(action==='backup'&&(!input.blob||input.blob.format!=='tw-au-backup-v1'||typeof input.blob.data!=='string'||input.blob.data.length>500000))return json({error:'备份文件格式无效或过大。'},400);
  const validation=validateStorageSource(source,value=>!!validWebDavUrl(value));if(validation)return json({error:validation},400);
  try{
   if(action==='test')return json(await testStorageSource(source,value=>!!validWebDavUrl(value)));
   const result=await transferStorageSource(source,action,input.blob,value=>!!validWebDavUrl(value));
   if(result.remoteRef&&source.id){const key='webdav:'+s.username,stored=await env.AUTH_KV.get(key,'json');if(stored){const settings=await unseal(env,stored),item=settings.destinations?.find(d=>d.id===source.id);if(item){item.remoteRef=result.remoteRef;await env.AUTH_KV.put(key,JSON.stringify(await seal(env,settings)))}}}
   return json(result);
  }catch(err){return json({error:err?.message||'存储源请求失败。'},502)}
 }
 if((path==='/api/webdav/settings'||path==='/api/storage/settings')){
  const s=await session(req,env);if(!s)return json({error:'登录已失效，请重新登录。'},401);const key='webdav:'+s.username;
  if(method==='GET'){const stored=await env.AUTH_KV.get(key,'json');return json({settings:stored?await unseal(env,stored):null})}
  if(method==='DELETE'){await env.AUTH_KV.delete(key);return json({ok:true})}
  if(method==='PUT'){
   let settings;try{settings=await readJson(req)}catch(err){return invalidJsonResponse(err)}
   let destinations=Array.isArray(settings?.destinations)?settings.destinations:(settings?.url?[{id:'legacy',name:'WebDAV',type:'webdav',url:settings.url,username:settings.username,password:settings.password}]:[]);
   if(typeof settings?.backupPassword!=='string'||settings.backupPassword.length<12||settings.backupPassword.length>256)return json({error:'备份加密密码需为 12 至 256 个字符。'},400);
   const ids=new Set();for(const destination of destinations){const error=validateStorageSource(destination,value=>!!validWebDavUrl(value));if(error)return json({error},400);if(typeof destination.id!=='string'||!destination.id||destination.id.length>128||ids.has(destination.id))return json({error:'存储源 ID 无效或重复。'},400);ids.add(destination.id)}
   const normalized={destinations,backupPassword:settings.backupPassword,enabled:settings.enabled!==false};
   await env.AUTH_KV.put(key,JSON.stringify(await seal(env,normalized)));return json({ok:true})
  }
  return json({error:'不支持的请求方法。'},405)
 }
 if(path==='/api/logout'&&method==='POST'){return json({ok:true},200,{'set-cookie':secureCookie('',0)});}
 if(path==='/api/me'&&method==='GET'){const s=await session(req,env);return s?json({username:s.username}):json({error:'请先登录。'},401)}
 if(path.startsWith('/api/')){
  const s=await session(req,env);if(!s)return json({error:'登录已失效，请重新登录。'},401);
  const key='accounts:'+s.username;
  if(path==='/api/accounts/delete'&&method==='POST'){
   let stage='request';try{
    let input;try{input=await readJson(req)}catch(err){return invalidJsonResponse(err)}
    if(!Number.isInteger(input?.index)||input.index<0||typeof input.password!=='string'||!input.account||typeof input.account.secret!=='string')return json({error:'删除请求格式无效。'},400);
    stage='password_check';const limit=await loginRateLimited(req,env);if(limit.limited)return json({error:'验证尝试过多，请稍后重试。',code:'DELETE_RATE_LIMITED'},429,{'retry-after':String(limit.wait)});const record=await env.AUTH_KV.get(userKey(s.username),'json');if(!record||!constantEqual(unb64(record.hash),unb64(await derive(input.password,unb64(record.salt),record.iterations||310000)))){await recordLoginFailure(limit.key,env);return json({error:'密码不正确，未删除账户。',code:'DELETE_PASSWORD_INVALID'},403)}await env.AUTH_KV.delete(limit.key);
    stage='account_load';const encrypted=await env.AUTH_KV.get(key,'json'),list=encrypted?await unseal(env,encrypted):[];
    const current=list[input.index],expected=input.account;if(!current||current.issuer!==expected.issuer||current.account!==expected.account||current.secret!==expected.secret)return json({error:'账户列表已变化，请刷新后重试。',code:'DELETE_ACCOUNT_CHANGED'},409);
    stage='encryption';list.splice(input.index,1);const sealed=JSON.stringify(await seal(env,list));stage='kv_write';await env.AUTH_KV.put(key,sealed);return json({ok:true});
   }catch(err){console.error('account deletion failed at '+stage,err);return json({error:'删除账户失败。',code:'ACCOUNT_DELETE_'+stage.toUpperCase()},500)}
  }
  if(path==='/api/accounts'&&method==='GET'){const encrypted=await env.AUTH_KV.get(key,'json');return json({accounts:encrypted?await unseal(env,encrypted):[]})}
  if(path==='/api/accounts'&&method==='PUT'){
   let stage='request';try{
    let input;try{input=await readJson(req)}catch(err){return invalidJsonResponse(err)}
    const {accounts,password}=input||{};stage='validation';if(!Array.isArray(accounts)||accounts.length>100)return json({error:'账户数据格式不正确（最多 100 个）。'},400);
    for(const a of accounts)if(!validAccount(a))return json({error:'账户内容无效：请检查名称、Base32 密钥、位数和刷新周期。'},400);
    stage='existing_load';const stored=await env.AUTH_KV.get(key,'json'),previous=stored?await unseal(env,stored):[];
    if(removesAccounts(previous,accounts)){stage='password_check';if(typeof password!=='string')return json({error:'删除账户前请验证登录密码。',code:'DELETE_PASSWORD_REQUIRED'},403);const limit=await loginRateLimited(req,env);if(limit.limited)return json({error:'验证尝试过多，请稍后重试。',code:'DELETE_RATE_LIMITED'},429,{'retry-after':String(limit.wait)});const user=await env.AUTH_KV.get(userKey(s.username),'json');if(!user||!constantEqual(unb64(user.hash),unb64(await derive(password,unb64(user.salt),user.iterations||310000)))){await recordLoginFailure(limit.key,env);return json({error:'密码不正确，账户未更改。',code:'DELETE_PASSWORD_INVALID'},403)}await env.AUTH_KV.delete(limit.key)}
    stage='encryption';const encrypted=JSON.stringify(await seal(env,accounts));stage='kv_write';await env.AUTH_KV.put(key,encrypted);return json({ok:true});
   }catch(err){console.error('account save failed at '+stage,err);return json({error:'账户保存失败。',code:'ACCOUNT_SAVE_'+stage.toUpperCase()},500)}
  }
  return json({error:'找不到此接口。'},404)
 }
 return env.ASSETS.fetch(req);
}
async function login(username,env){const days=Math.min(30,Math.max(1,Number(env.SESSION_DAYS)||7)),exp=Date.now()+days*864e5,normalized=username.toLowerCase(),token=await sessionToken(normalized,exp,env);return json({username:normalized},200,{'set-cookie':secureCookie(token,days*86400)});}
export default {fetch(req,env){return route(req,env).catch(err=>{console.error(err);return json({error:'服务暂时不可用。'},500)})}};
