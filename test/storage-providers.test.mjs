import test from 'node:test';
import assert from 'node:assert/strict';
import { testStorageSource, transferStorageSource, validateStorageSource } from '../storage-providers.js';

const isPublicHttps = value => {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && !url.hash && !url.hostname.endsWith('.private');
  } catch { return false; }
};
const blob = { format: 'tw-au-backup-v1', data: 'encrypted-payload' };

test('S3 backup uses SigV4 and a namespaced object key', async t => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  let request;
  globalThis.fetch = async (url, init) => { request = { url: String(url), init }; return new Response('', { status: 200 }); };
  const source = { id: 's3-1', name: 'S3', type: 's3', endpoint: 'https://s3.example.com', region: 'us-east-1', bucket: 'backup-bucket', prefix: 'tw-au/user', accessKeyId: 'ACCESS', secretAccessKey: 'SECRET' };
  assert.equal(validateStorageSource(source, isPublicHttps), null);
  assert.deepEqual(await transferStorageSource(source, 'backup', blob, isPublicHttps), { ok: true });
  assert.equal(request.init.method, 'PUT');
  assert.match(request.init.headers.authorization, /^AWS4-HMAC-SHA256 Credential=ACCESS\//);
  assert.match(request.url, /backup-bucket\/tw-au\/user\/authenticator-backup\.json$/);
  const aws = { ...source, endpoint: '' };
  await transferStorageSource(aws, 'backup', blob, isPublicHttps);
  assert.match(request.url, /^https:\/\/backup-bucket\.s3\.us-east-1\.amazonaws\.com\/tw-au\/user\/authenticator-backup\.json$/);
});

test('Telegram updates the prior backup message in place and restores its document', async t => {
  const originalFetch=globalThis.fetch;t.after(()=>{globalThis.fetch=originalFetch});const calls=[];
  globalThis.fetch=async(url,init={})=>{const target=String(url);calls.push({target,init});if(target.includes('/sendDocument'))return Response.json({ok:true,result:{message_id:77,chat:{id:-100123},document:{file_id:'remote-file-id'}}});if(target.includes('/editMessageMedia'))return Response.json({ok:true,result:{message_id:77,chat:{id:-100123},document:{file_id:'updated-file-id'}}});if(target.includes('/getFile?'))return Response.json({ok:true,result:{file_path:'documents/backup.json'}});return Response.json(blob)};
  const source={id:'telegram-1',name:'Telegram',type:'telegram',botToken:`123456:${'A'.repeat(30)}`,chatId:'-100123'};
  const sent=await transferStorageSource(source,'backup',blob,isPublicHttps);assert.deepEqual(sent.remoteRef,{fileId:'remote-file-id',messageId:77,chatId:-100123});
  const updated=await transferStorageSource({...source,remoteRef:sent.remoteRef},'backup',blob,isPublicHttps);assert.deepEqual(updated.remoteRef,{fileId:'updated-file-id',messageId:77,chatId:-100123});assert.equal(calls.filter(call=>call.target.includes('/editMessageMedia')).length,1);assert.equal(calls.filter(call=>call.target.includes('/sendDocument')).length,1);
  const restored=await transferStorageSource({...source,remoteRef:updated.remoteRef},'restore',null,isPublicHttps);assert.deepEqual(restored.blob,blob);assert.match(calls.find(call=>call.target.includes('/getFile?')).target,/updated-file-id/);
});

test('storage source validation rejects non-HTTPS endpoints', () => {
  const source = { id: 'd', name: 'Bad endpoint', type: 's3', endpoint: 'http://object.example.com', region: 'us-east-1', bucket: 'backup-bucket', accessKeyId: 'ACCESS', secretAccessKey: 'SECRET' };
  assert.match(validateStorageSource(source, isPublicHttps), /HTTPS/);
});

test('WebDAV test, backup and restore use the configured public HTTPS URL', async t => {
  const originalFetch=globalThis.fetch;t.after(()=>{globalThis.fetch=originalFetch});const calls=[];
  globalThis.fetch=async(url,init)=>{calls.push({url:String(url),init});if(init.method==='HEAD')return new Response(null,{status:404});if(init.method==='PUT')return new Response(null,{status:201});return Response.json(blob)};
  const source={id:'dav',name:'DAV',type:'webdav',url:'https://dav.example.com/backups/',username:'user',password:'password'};
  assert.deepEqual(await testStorageSource(source,isPublicHttps),{ok:true});
  assert.deepEqual(await transferStorageSource(source,'backup',blob,isPublicHttps),{ok:true});
  assert.deepEqual((await transferStorageSource(source,'restore',null,isPublicHttps)).blob,blob);
  assert.equal(calls[0].init.redirect,'manual');
  assert.match(calls[0].url,/backups\/authenticator-backup\.json$/);
  assert.match(calls[0].init.headers.authorization,/^Basic /);
});

test('S3 HEAD not-found is accepted and GET parses JSON content', async t => {
  const originalFetch=globalThis.fetch;t.after(()=>{globalThis.fetch=originalFetch});let current='';
  globalThis.fetch=async(_url,init)=>{current=init.method;return current==='HEAD'?new Response(null,{status:404}):Response.json(blob)};
  const source={id:'s3',name:'S3',type:'s3',endpoint:'https://objects.example.com',region:'us-east-1',bucket:'backup-bucket',accessKeyId:'KEY',secretAccessKey:'SECRET'};
  assert.deepEqual(await testStorageSource(source,isPublicHttps),{ok:true});
  assert.deepEqual((await transferStorageSource(source,'restore',null,isPublicHttps)).blob,blob);
  assert.equal(current,'GET');
});

test('Telegram falls back to a new message when edit is unavailable and reports undeleted old files', async t => {
  const originalFetch=globalThis.fetch;t.after(()=>{globalThis.fetch=originalFetch});const calls=[];
  globalThis.fetch=async(url)=>{const target=String(url);calls.push(target);if(target.includes('/editMessageMedia'))return Response.json({ok:false});if(target.includes('/sendDocument'))return Response.json({ok:true,result:{message_id:88,chat:{id:12},document:{file_id:'new-file'}}});return Response.json({ok:false});};
  const source={id:'tg',name:'TG',type:'telegram',botToken:`123456:${'A'.repeat(30)}`,chatId:'12',remoteRef:{fileId:'old-file',messageId:7,chatId:12}};
  const result=await transferStorageSource(source,'backup',blob,isPublicHttps);
  assert.deepEqual(result.remoteRef,{fileId:'new-file',messageId:88,chatId:12});
  assert.match(result.warning,/旧文件仍保留/);
  assert.equal(calls.filter(url=>url.includes('/editMessageMedia')).length,1);
  assert.equal(calls.filter(url=>url.includes('/sendDocument')).length,1);
  assert.equal(calls.filter(url=>url.includes('/deleteMessage')).length,1);
});

test('WebDAV non-success statuses and invalid source types fail closed', async t => {
  const originalFetch=globalThis.fetch;t.after(()=>{globalThis.fetch=originalFetch});
  globalThis.fetch=async()=>new Response(null,{status:500});
  const source={id:'dav',name:'DAV',type:'webdav',url:'https://dav.example.com/backup.json',username:'user',password:'password'};
  await assert.rejects(testStorageSource(source,isPublicHttps),/HTTP 500/);
  await assert.rejects(transferStorageSource(source,'backup',blob,isPublicHttps),/HTTP 500/);
  assert.match(validateStorageSource({...source,type:'unknown'},isPublicHttps),/不支持/);
});
