import test from 'node:test';
import assert from 'node:assert/strict';
import { transferStorageSource, validateStorageSource } from '../storage-providers.js';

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
