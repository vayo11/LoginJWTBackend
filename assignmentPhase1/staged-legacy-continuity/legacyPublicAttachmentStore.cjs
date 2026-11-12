'use strict';
// LOCAL PREPARATION. Existing account/container ACL read, ANONYMOUS byte read.
// No arbitrary fetch, credentials, createIfNotExists, upload, delete or setACL.
const CONTAINER='autismodocumentos',MAX_BYTES=10*1024*1024;
const deny=()=>{throw Object.assign(Error('CONTINUITY_ATTACHMENT_UNAVAILABLE'),{code:'CONTINUITY_ATTACHMENT_UNAVAILABLE',status:404});};
function createLegacyPublicAttachmentStore({container,createAnonymousBlobClient,maxBytes=MAX_BYTES,timeoutMs=10000,maxConcurrent=4}={}){
 if(typeof container?.getAccessPolicy!=='function'||typeof createAnonymousBlobClient!=='function'||maxBytes!==MAX_BYTES||!Number.isInteger(timeoutMs)||timeoutMs<1||timeoutMs>30000||!Number.isInteger(maxConcurrent)||maxConcurrent<1||maxConcurrent>8)throw Error('CONTINUITY_PUBLIC_STORE_REQUIRED');
 let base;try{base=new URL(container.url);}catch{throw Error('CONTINUITY_LEGACY_ORIGIN_INVALID');}
 if(base.protocol!=='https:'||!/^[a-z0-9]{3,24}\.blob\.core\.windows\.net$/.test(base.hostname)||base.port||base.username||base.password||base.search||base.hash||base.pathname!=='/'+CONTAINER||container.url!==base.href)throw Error('CONTINUITY_LEGACY_ORIGIN_INVALID');
 const key=/^\d{13}-\d{1,10}(?:\.[A-Za-z0-9]{1,10})?$/;
 function parse(raw){if(typeof raw!=='string'||raw.length>500)deny();let u;try{u=new URL(raw);}catch{deny();}const name=u.pathname.slice(base.pathname.length+1);if(u.origin!==base.origin||u.username||u.password||u.search||u.hash||u.pathname!==base.pathname+'/'+name||!key.test(name)||raw!==base.href+'/'+name)deny();return {name,url:raw};}
 let pending=0;
 async function read(raw){const approved=parse(raw);if(pending>=maxConcurrent)deny();pending++;const control=new AbortController();let timer;const alive=()=>{if(control.signal.aborted)deny();};
  const publicAcl=async()=>{alive();const p=await container.getAccessPolicy({abortSignal:control.signal});if(!p||!['blob','container'].includes(p.blobPublicAccess))deny();alive();};
  const work=Promise.resolve().then(async()=>{await publicAcl();
   // Host must supply new ExistingSdk.BlobClient(url), with NO credentials.
   // Never derive a credential-bearing client from container.getBlobClient().
   const blob=createAnonymousBlobClient(approved.url);if(!blob||blob.url!==approved.url||typeof blob.getProperties!=='function'||typeof blob.download!=='function')deny();
   const p=await blob.getProperties({abortSignal:control.signal});alive();if(!Number.isSafeInteger(p.contentLength)||p.contentLength<1||p.contentLength>maxBytes||typeof p.etag!=='string'||!p.etag)deny();
   const result=await blob.download(0,p.contentLength,{conditions:{ifMatch:p.etag},abortSignal:control.signal});alive();
   if(result.contentLength!==p.contentLength||result.etag!==p.etag||!result.readableStreamBody||typeof result.readableStreamBody[Symbol.asyncIterator]!=='function')deny();
   const chunks=[];let size=0;try{for await(const chunk of result.readableStreamBody){alive();if(!Buffer.isBuffer(chunk))deny();size+=chunk.length;if(size>p.contentLength||size>maxBytes)deny();chunks.push(chunk);}}catch(e){result.readableStreamBody.destroy?.();throw e;}if(size!==p.contentLength)deny();await publicAcl();return Buffer.concat(chunks,size);
  });
  work.then(()=>pending--,()=>pending--);const deadline=new Promise((_,reject)=>{timer=setTimeout(()=>{control.abort();reject(Object.assign(Error('CONTINUITY_ATTACHMENT_UNAVAILABLE'),{status:404,code:'CONTINUITY_ATTACHMENT_UNAVAILABLE'}));},timeoutMs);});
  try{return await Promise.race([work,deadline]);}catch{deny();}finally{clearTimeout(timer);}
 }
 return Object.freeze({read,canRead(raw){try{parse(raw);return true;}catch{return false;}},maxBytes,policy:'anonymous-existing-public-blob-only'});
}
module.exports={createLegacyPublicAttachmentStore,CONTAINER,MAX_BYTES};
