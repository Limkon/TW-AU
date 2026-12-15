const encoder = new TextEncoder();
const remoteFetch=(url,init={})=>fetch(url,{...init,signal:init.signal||AbortSignal.timeout(15000)});
const hex = bytes => [...new Uint8Array(bytes)].map(b=>b.toString(16).padStart(2,'0')).join('');
const sha256 = async value => hex(await crypto.subtle.digest('SHA-256', typeof value==='string'?encoder.encode(value):value));
const hmac = async (key,value) => new Uint8Array(await crypto.subtle.sign('HMAC', await crypto.subtle.importKey('raw',key,{name:'HMAC',hash:'SHA-256'},false,['sign']),encoder.encode(value)));
const amzDate = date => date.toISOString().replace(/[:-]|\.\d{3}/g,'');
const encodePath = path => path.split('/').map(part=>encodeURIComponent(part)).join('/');
async function readBackupJson(response, label){const declared=Number(response.headers.get('content-length')||0);if(declared>500000)throw new Error('备份文件过大。');const reader=response.body?.getReader();if(!reader)throw new Error(`${label} 没有返回备份内容。`);const chunks=[];let size=0;while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>500000){await reader.cancel();throw new Error('备份文件过大。')}chunks.push(value)}const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength}let text;try{text=new TextDecoder('utf-8',{fatal:true}).decode(bytes)}catch{throw new Error(`${label} 文件编码无效。`)}try{return JSON.parse(text)}catch{throw new Error(`${label} 返回的文件不是有效 JSON。`)}}

export function validateStorageSource(source, isPublicHttps) {
  if (!source || typeof source !== 'object' || typeof source.name !== 'string' || !source.name.trim() || source.name.length>100) return '请为存储源填写名称。';
  if (!['webdav','s3','r2','telegram'].includes(source.type)) return '不支持的存储源类型。';
  if (source.type==='webdav') {
    if (typeof source.url!=='string' || source.url.length>2000 || !isPublicHttps(source.url) || typeof source.username!=='string' || source.username.length>300 || typeof source.password!=='string' || source.password.length>1000) return 'WebDAV 配置无效：请提供公网 HTTPS 地址和凭据。';
    return null;
  }
  if (source.type==='s3' || source.type==='r2') {
    if (typeof source.bucket!=='string'||!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(source.bucket) || typeof source.region!=='string'||!/^[a-z0-9-]{1,64}$/.test(source.region) || typeof source.accessKeyId!=='string'||!source.accessKeyId||source.accessKeyId.length>256 || typeof source.secretAccessKey!=='string'||!source.secretAccessKey||source.secretAccessKey.length>512 || typeof (source.prefix||'')!=='string'||(source.prefix||'').length>500||(source.prefix||'').split('/').some(part=>part==='.'||part==='..')) return 'S3 配置无效：请检查 Bucket、Region、对象前缀和访问密钥。';
    if (source.type==='r2' && (typeof source.accountId!=='string'||!/^[a-f0-9]{32}$/i.test(source.accountId))) return 'Cloudflare R2 Account ID 必须为 32 位十六进制字符串。';
    if (source.endpoint) {let endpoint;try{endpoint=new URL(source.endpoint)}catch{return 'S3 Endpoint 必须是有效的公网 HTTPS 地址。'}if(source.endpoint.length>2000||!isPublicHttps(source.endpoint)||endpoint.search||endpoint.hash)return 'S3 Endpoint 必须是有效的公网 HTTPS 地址，不能包含查询参数或片段。'}
    return null;
  }
  if (typeof source.botToken!=='string'||source.botToken.length>256||!/^\d+:[A-Za-z0-9_-]{20,}$/.test(source.botToken)||typeof source.chatId!=='string'||!source.chatId||source.chatId.length>128||(source.remoteRef!==undefined&&!(typeof source.remoteRef==='string'&&source.remoteRef.length<=1024)&&!(source.remoteRef&&typeof source.remoteRef==='object'&&typeof source.remoteRef.fileId==='string'&&source.remoteRef.fileId.length<=1024&&Number.isSafeInteger(Number(source.remoteRef.messageId))&&(typeof source.remoteRef.chatId==='string'||Number.isSafeInteger(source.remoteRef.chatId))))) return 'Telegram 配置无效：请填写 Bot Token 和 Chat ID。';
  return null;
}

async function signedS3Request(source, method, body) {
  const region=source.region || 'auto';
  let endpoint=source.endpoint?.trim(),virtualHostStyle=false;
  if (source.type==='r2') endpoint=`https://${source.accountId}.r2.cloudflarestorage.com`;
  else if (!endpoint){endpoint=`https://${source.bucket}.s3.${region}.amazonaws.com`;virtualHostStyle=true}
  const base=new URL(endpoint);
  const key=(source.prefix||'').replace(/^\/+|\/+$/g,'');
  const objectKey=[key,'authenticator-backup.json'].filter(Boolean).join('/');
  const uri=`${base.pathname.replace(/\/$/,'')}/${virtualHostStyle?'':`${encodeURIComponent(source.bucket)}/`}${encodePath(objectKey)}`.replace(/\/+/g,'/');
  const url=new URL(base.origin+uri);
  const now=new Date(), date=amzDate(now), shortDate=date.slice(0,8), payload=body===null?'':JSON.stringify(body), payloadHash=await sha256(payload);
  const headers={'x-amz-content-sha256':payloadHash,'x-amz-date':date};
  const signedHeaders='host;x-amz-content-sha256;x-amz-date';
  const canonicalHeaders=`host:${url.host}\nx-amz-content-sha256:${payloadHash}\nx-amz-date:${date}\n`;
  const canonicalRequest=[method,url.pathname,'',canonicalHeaders,signedHeaders,payloadHash].join('\n');
  const scope=`${shortDate}/${region}/s3/aws4_request`;
  const toSign=`AWS4-HMAC-SHA256\n${date}\n${scope}\n${await sha256(canonicalRequest)}`;
  const kDate=await hmac(encoder.encode('AWS4'+source.secretAccessKey),shortDate),kRegion=await hmac(kDate,region),kService=await hmac(kRegion,'s3'),kSigning=await hmac(kService,'aws4_request'),signature=hex(await hmac(kSigning,toSign));
  headers.authorization=`AWS4-HMAC-SHA256 Credential=${source.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  if(body!==null)headers['content-type']='application/json';
  const response=await remoteFetch(url.href,{method,headers,body:body===null?undefined:payload,redirect:'manual'});
  if(method==='HEAD'&&response.status===404)return null;if(!response.ok)throw new Error(`S3 请求失败（HTTP ${response.status}）。请检查 Endpoint、Region、Bucket 和密钥权限。`);
  if(method!=='GET')return null;
  return readBackupJson(response,'S3');
}

export async function testStorageSource(source, isPublicHttps) {
  const validation=validateStorageSource(source,isPublicHttps);if(validation)throw new Error(validation);
  if(source.type==='webdav'){
    const target=new URL(source.url);if(!target.pathname.toLowerCase().endsWith('.json'))target.pathname=target.pathname.replace(/\/+$/,'')+'/authenticator-backup.json';
    const headers={authorization:'Basic '+btoa(String.fromCharCode(...encoder.encode(source.username+':'+source.password)))};
    const response=await remoteFetch(target.href,{method:'HEAD',headers,redirect:'manual'});
    if(response.status===200||response.status===404)return {ok:true};
    throw new Error(`WebDAV 测试失败（HTTP ${response.status}）。`);
  }
  if(source.type==='s3'||source.type==='r2'){
    await signedS3Request(source,'HEAD',null);return {ok:true};
  }
  const api=`https://api.telegram.org/bot${source.botToken}`;
  const response=await remoteFetch(`${api}/getChat?chat_id=${encodeURIComponent(source.chatId)}`),result=await response.json().catch(()=>null);
  if(!response.ok||!result?.ok)throw new Error('Telegram 测试失败，请确认 Bot Token、Chat ID 及机器人是否有权访问该对话。');
  return {ok:true};
}

export async function transferStorageSource(source, action, blob, isPublicHttps) {
  const validation=validateStorageSource(source,isPublicHttps); if(validation)throw new Error(validation);
  if(source.type==='webdav') {
    const target=new URL(source.url); if(!target.pathname.toLowerCase().endsWith('.json')) target.pathname=target.pathname.replace(/\/+$/,'')+'/authenticator-backup.json';
    const auth=btoa(String.fromCharCode(...encoder.encode(source.username+':'+source.password))),headers={authorization:'Basic '+auth};
    if(action==='backup'){
      const payload=JSON.stringify(blob),staging=new URL(target.href);staging.pathname=staging.pathname.replace(/\.json$/i,'.tmp.json');
      const upload=await remoteFetch(staging.href,{method:'PUT',headers:{...headers,'content-type':'application/json'},body:payload,redirect:'manual'});
      if(!upload.ok)throw new Error(`WebDAV 临时备份上传失败（HTTP ${upload.status}）；旧备份未修改。`);
      const staged=await remoteFetch(staging.href,{headers,redirect:'manual'});
      if(!staged.ok)throw new Error(`临时备份已上传，但回读失败（HTTP ${staged.status}）；旧备份未修改，临时文件保留于 ${staging.pathname}。`);
      const stagedJson=await readBackupJson(staged,'WebDAV 临时备份');
      if(JSON.stringify(stagedJson)!==payload)throw new Error(`临时备份回读校验不一致；旧备份未修改，临时文件保留于 ${staging.pathname}。`);
      let moved;try{moved=await remoteFetch(staging.href,{method:'MOVE',headers:{...headers,destination:target.href,overwrite:'T'},redirect:'manual'})}catch(error){throw new Error(`临时备份已验证，但 MOVE 请求中断，最终状态不确定。请检查远端目标及临时文件 ${staging.pathname}；不要据此判断旧文件未变。`)}
      if(!moved.ok){if(moved.status===403||moved.status===405||moved.status===501){const fallback=await remoteFetch(target.href,{method:'PUT',headers:{...headers,'content-type':'application/json'},body:payload,redirect:'manual'});if(!fallback.ok)throw new Error(`服务器不支持 MOVE，降级 PUT 失败（HTTP ${fallback.status}）；已验证的临时备份保留在 ${staging.pathname}，正式文件状态可能不完整。`);const checkedResponse=await remoteFetch(target.href,{headers,redirect:'manual'});if(!checkedResponse.ok)throw new Error(`降级 PUT 已返回成功但正式文件回读失败（HTTP ${checkedResponse.status}）；临时备份保留在 ${staging.pathname}。`);if(JSON.stringify(await readBackupJson(checkedResponse,'WebDAV 降级 PUT'))!==payload)throw new Error(`降级 PUT 后正式文件校验不一致；临时备份保留在 ${staging.pathname}。`);try{await remoteFetch(staging.href,{method:'DELETE',headers,redirect:'manual'})}catch{}return{ok:true,warning:'服务器不支持 MOVE，已在验证临时文件后降级为直接 PUT；正式文件已回读校验。'}}throw new Error(`临时备份已验证，但 MOVE 失败（HTTP ${moved.status}）；最终状态不确定，请检查远端目标及临时文件 ${staging.pathname}。`)}
      const final=await remoteFetch(target.href,{headers,redirect:'manual'});
      if(!final.ok)throw new Error(`MOVE 已返回成功，但最终备份回读失败（HTTP ${final.status}）；请检查远端文件。`);
      if(JSON.stringify(await readBackupJson(final,'WebDAV 最终备份'))!==payload)throw new Error('MOVE 后最终备份内容校验失败；请检查远端文件。');
      return {ok:true};
    }
    const staging=new URL(target.href);staging.pathname=staging.pathname.replace(/\.json$/i,'.tmp.json');let restoredBlob,primaryError=null;try{const response=await remoteFetch(target.href,{headers,redirect:'manual'});if(!response.ok)throw new Error(`WebDAV 下载失败（HTTP ${response.status}）。`);restoredBlob=await readBackupJson(response,'WebDAV')}catch(error){primaryError=error}let stagingBlob=null;try{const staged=await remoteFetch(staging.href,{headers,redirect:'manual'});if(staged.ok)stagingBlob=await readBackupJson(staged,'WebDAV 临时备份')}catch{}if(!restoredBlob){if(!stagingBlob)throw primaryError||new Error('WebDAV 没有可恢复的备份。');return{blob:stagingBlob,recoveredFromStaging:true}}return{blob:restoredBlob,...(stagingBlob?{fallbackBlob:stagingBlob}:{})};
  }
  if(source.type==='s3'||source.type==='r2') return action==='backup'?(await signedS3Request(source,'PUT',blob),{ok:true}):{blob:await signedS3Request(source,'GET',null)};
  const api=`https://api.telegram.org/bot${source.botToken}`;
  if(action==='backup') {
    const document=new Blob([JSON.stringify(blob)],{type:'application/json'});
    const prior=source.remoteRef&&typeof source.remoteRef==='object'?source.remoteRef:null;
    if(prior?.messageId&&prior?.chatId){
      const form=new FormData();form.append('chat_id',String(prior.chatId));form.append('message_id',String(prior.messageId));form.append('media',JSON.stringify({type:'document',media:'attach://backup',caption:'TW-AU 加密验证器备份'}));form.append('backup',document,'authenticator-backup.json');
      const edited=await remoteFetch(`${api}/editMessageMedia`,{method:'POST',body:form});const result=await edited.json().catch(()=>null);
      if(edited.ok&&result?.ok&&result.result?.document?.file_id)return {ok:true,remoteRef:{fileId:result.result.document.file_id,messageId:prior.messageId,chatId:prior.chatId}};
      // Telegram only permits editing eligible recent messages. If it cannot edit, send a new message and try to remove the old one.
      const formNew=new FormData();formNew.append('chat_id',source.chatId);formNew.append('document',document,'authenticator-backup.json');
      const sent=await remoteFetch(`${api}/sendDocument`,{method:'POST',body:formNew}),sentResult=await sent.json().catch(()=>null);
      if(!sent.ok||!sentResult?.ok||!sentResult.result?.document?.file_id)throw new Error('Telegram 无法覆盖旧消息，且新备份上传失败。');
      const newRef={fileId:sentResult.result.document.file_id,messageId:sentResult.result.message_id,chatId:sentResult.result.chat?.id??source.chatId};
      let removed=false;try{const deleted=await remoteFetch(`${api}/deleteMessage`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({chat_id:prior.chatId,message_id:prior.messageId})}),deleteResult=await deleted.json().catch(()=>null);removed=deleted.ok&&!!deleteResult?.ok}catch{}
      return {ok:true,remoteRef:newRef,...(removed?{}:{warning:'Telegram 不允许编辑或删除旧备份消息；本次已发送新文件，旧文件仍保留。'})};
    }
    const form=new FormData();form.append('chat_id',source.chatId);form.append('document',document,'authenticator-backup.json');
    const response=await remoteFetch(`${api}/sendDocument`,{method:'POST',body:form});const result=await response.json().catch(()=>null);
    if(!response.ok||!result?.ok||!result.result?.document?.file_id)throw new Error('Telegram 上传失败，请检查 Bot Token、Chat ID 和机器人权限。');
    return {ok:true,remoteRef:{fileId:result.result.document.file_id,messageId:result.result.message_id,chatId:result.result.chat?.id??source.chatId}};
  }
  if(!source.remoteRef)throw new Error('该 Telegram 存储源还没有已上传的备份文件。');
  const fileId=typeof source.remoteRef==='string'?source.remoteRef:source.remoteRef.fileId;
  if(!fileId)throw new Error('Telegram 备份引用无效，请重新上传一次备份。');
  const lookup=await remoteFetch(`${api}/getFile?file_id=${encodeURIComponent(fileId)}`);const file=await lookup.json().catch(()=>null);
  if(!lookup.ok||!file?.ok||!file.result?.file_path)throw new Error('Telegram 无法读取备份文件；请重新上传一次备份。');
  const download=await remoteFetch(`https://api.telegram.org/file/bot${source.botToken}/${file.result.file_path}`); if(!download.ok)throw new Error('从 Telegram 下载备份失败。');
  return {blob:await readBackupJson(download,'Telegram')};
}
