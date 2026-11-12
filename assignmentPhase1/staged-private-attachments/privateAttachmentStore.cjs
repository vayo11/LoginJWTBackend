'use strict';
// PREPARATION ONLY. Inject a dedicated, provisioned private Azure container SDK client.
// No connection strings, SDK initialisation, container creation or ACL modification here.
const {randomUUID,createHash}=require('node:crypto');
const bad=(code)=>{throw Object.assign(new Error(code),{code});};
const key=v=>typeof v==='string'&&/^chat\/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(v);
function createPrivateAttachmentStore({container,maxBytes=10*1024*1024,uuid=randomUUID,timeoutMs=10000,maxConcurrent=4}={}){
 if(!container||typeof container.getAccessPolicy!=='function'||typeof container.getBlockBlobClient!=='function'||!Number.isInteger(maxBytes)||maxBytes<1||maxBytes>10*1024*1024||!Number.isInteger(timeoutMs)||timeoutMs<1||timeoutMs>30000||!Number.isInteger(maxConcurrent)||maxConcurrent<1||maxConcurrent>8)bad('PRIVATE_STORE_CONFIGURATION_REQUIRED');
 let active=0;
 async function bounded(fn){if(active>=maxConcurrent)bad('ATTACHMENT_STORE_BUSY');active++;const control=new AbortController();let timer;const operation=Promise.resolve().then(()=>fn(control.signal));operation.then(()=>active--,()=>active--);const deadline=new Promise((_,reject)=>{timer=setTimeout(()=>{control.abort();reject(Object.assign(new Error('ATTACHMENT_STORE_TIMEOUT'),{code:'ATTACHMENT_STORE_TIMEOUT'}));},timeoutMs);});try{return await Promise.race([operation,deadline]);}finally{clearTimeout(timer);}}
 async function verify(signal){if(signal.aborted)bad('ATTACHMENT_STORE_TIMEOUT');const p=await container.getAccessPolicy({abortSignal:signal});if(!p||typeof p!=='object'||p.blobPublicAccess!==undefined)bad('PRIVATE_CONTAINER_REQUIRED');if(signal.aborted)bad('ATTACHMENT_STORE_TIMEOUT');}
 async function put(buffer){if(!Buffer.isBuffer(buffer)||!buffer.length||buffer.length>maxBytes)bad('ATTACHMENT_SIZE_INVALID');return bounded(async signal=>{await verify(signal);const blobName='chat/'+uuid();if(!key(blobName))bad('ATTACHMENT_KEY_INVALID');await container.getBlockBlobClient(blobName).upload(buffer,buffer.length,{abortSignal:signal,conditions:{ifNoneMatch:'*'},blobHTTPHeaders:{blobContentType:'application/octet-stream',blobCacheControl:'private, no-store'}});await verify(signal);return {blobName,bytes:buffer.length,sha256:createHash('sha256').update(buffer).digest('hex')};});}
 async function read(blobName,expected){if(!key(blobName))bad('ATTACHMENT_KEY_INVALID');if(!expected||!Number.isInteger(expected.bytes)||expected.bytes<1||expected.bytes>maxBytes||typeof expected.sha256!=='string'||! /^[0-9a-f]{64}$/.test(expected.sha256))bad('ATTACHMENT_METADATA_INVALID');return bounded(async signal=>{await verify(signal);const blob=container.getBlockBlobClient(blobName),p=await blob.getProperties({abortSignal:signal});if(p.contentLength!==expected.bytes||typeof p.etag!=='string'||!p.etag)bad('ATTACHMENT_METADATA_INVALID');const bytes=await blob.downloadToBuffer(0,p.contentLength,{abortSignal:signal,conditions:{ifMatch:p.etag}});if(!Buffer.isBuffer(bytes)||bytes.length!==expected.bytes||createHash('sha256').update(bytes).digest('hex')!==expected.sha256)bad('ATTACHMENT_INTEGRITY_FAILED');await verify(signal);return bytes;});}
 async function putKnown(blobName,buffer,expected){
  if(!key(blobName))bad('ATTACHMENT_KEY_INVALID');
  if(!Buffer.isBuffer(buffer)||!buffer.length||buffer.length>maxBytes||!expected||expected.bytes!==buffer.length||expected.sha256!==createHash('sha256').update(buffer).digest('hex'))bad('ATTACHMENT_METADATA_INVALID');
  let existed=false;
  await bounded(async signal=>{await verify(signal);try{await container.getBlockBlobClient(blobName).upload(buffer,buffer.length,{abortSignal:signal,conditions:{ifNoneMatch:'*'},blobHTTPHeaders:{blobContentType:'application/octet-stream',blobCacheControl:'private, no-store'}});}catch(e){if(e.statusCode===412&&e.code==='ConditionNotMet'||e.statusCode===409&&e.code==='BlobAlreadyExists')existed=true;else throw e;}await verify(signal);});
  // Always verify persisted content, including a retry after an unknown outcome.
  // A conditional failure is NOT success until bytes/hash and private ACL match.
  await read(blobName,expected);
  return {blobName,bytes:expected.bytes,sha256:expected.sha256,existed};
 }
 return {put,putKnown,read};
}
module.exports={createPrivateAttachmentStore};
