'use strict';
// Local preparation only. No sender, credential, endpoint or production store is created here.
const {randomUUID}=require('node:crypto');
const fail=(code,status=400)=>{throw Object.assign(new Error(code),{code,status});};
const subject=x=>{if(!['string','number'].includes(typeof x)||typeof x==='number'&&!Number.isSafeInteger(x))fail('PUSH_ID_INVALID');const s=String(x);if(!/^[1-9]\d{0,9}$/.test(s)||Number(s)>2147483647)fail('PUSH_ID_INVALID');return s;};
const uuid=x=>{if(typeof x!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(x))fail('PUSH_CALL_INVALID');return x;};
const token=x=>{if(typeof x!=='string'||x.length<20||x.length>4096||/[\x00-\x20]/.test(x))fail('PUSH_DEVICE_INVALID');return x;};
function expires(x){const n=x instanceof Date?x.getTime():typeof x==='number'?x:typeof x==='string'&&/T.*(?:Z|[+-]\d\d:\d\d)$/.test(x)?Date.parse(x):NaN;if(!Number.isSafeInteger(n))fail('PUSH_EXPIRY_INVALID');return n;}
function createScopedPush({store,authorizeRegistration,authorizePush,sender,now=Date.now,revision=randomUUID,senderTimeoutMs=5000}={}){
 if(!Number.isInteger(senderTimeoutMs)||senderTimeoutMs<1||senderTimeoutMs>10000)throw Error('PUSH_TIMEOUT_INVALID');
 for(const name of ['register','unregister','list','claim','finish','remove','isCurrent'])if(typeof store?.[name]!=='function')throw Error('SCOPED_PUSH_STORE_REQUIRED');
 if(typeof authorizeRegistration!=='function'||typeof authorizePush!=='function'||typeof sender?.send!=='function')throw Error('SCOPED_PUSH_AUTHORIZATION_REQUIRED');
 async function identity(claims){const a=await authorizeRegistration({claims});if(!a||subject(a.id)!==subject(claims?.id)||!['parent','therapist'].includes(a.role)||!Number.isSafeInteger(a.sv)||a.sv<0||a.sv!==(claims.sv??0)||expires(a.expiresAt)!==claims.exp*1000||expires(a.expiresAt)<=now())fail('PUSH_SESSION_INVALID',401);return a;}
 async function register({claims,...device}){const a=await identity(claims);token(device.token);if(device.appKey!==(a.role==='parent'?'parents':'therapists')||!['android','web'].includes(device.platform)||typeof device.installationId!=='string'||!/^[A-Za-z0-9-]{8,80}$/.test(device.installationId))fail('PUSH_DEVICE_INVALID');const record={version:1,revision:uuid(revision()),userId:subject(a.id),sessionVersion:a.sv,expiresAt:expires(a.expiresAt),token:device.token,appKey:device.appKey,installationId:device.installationId,platform:device.platform};await store.register(record);return {success:true};}
 async function unregister({claims,token:deviceToken}){const a=await identity(claims);await store.unregister({userId:subject(a.id),sessionVersion:a.sv,token:token(deviceToken)});return {success:true};}
 async function deliver({claims,callId,to}){callId=uuid(callId);to=subject(to);const records=await store.list(to);if(!Array.isArray(records)||records.length>8)fail('PUSH_REGISTRY_UNAVAILABLE',503);let deliveredCount=0,uncertainCount=0;
  for(const d of records){if(d?.version!==1||d.userId!==to||!Number.isSafeInteger(d.sessionVersion)||d.sessionVersion<0||!Number.isSafeInteger(d.expiresAt)||d.expiresAt<=now())continue;token(d.token);uuid(d.revision);if(!['android','web'].includes(d.platform))continue;
   let claimed=false;
   try{let a=await authorizePush({claims,callId,to,deviceSessionVersion:d.sessionVersion,deviceExpiresAt:d.expiresAt});
    const validate=()=>{if(!a||a.callId!==callId||subject(a.to)!==to||subject(a.from)!==subject(claims?.id)||a.status!=='ringing'||expires(a.expiresAt)<=now())fail('PUSH_CALL_REVOKED',403);subject(a.scope?.childId);subject(a.scope?.conversationId);uuid(a.scope?.epochId);};validate();
    const state=await store.claim({record:d,callId,expiresAt:Math.min(expires(a.expiresAt),d.expiresAt)});
    if(state==='delivered'){deliveredCount++;continue;}if(state==='pending'||state==='unknown'){uncertainCount++;continue;}if(state!=='claimed')continue;claimed=true;
    a=await authorizePush({claims,callId,to,deviceSessionVersion:d.sessionVersion,deviceExpiresAt:d.expiresAt});validate();
    if(!await store.isCurrent(d))fail('PUSH_DEVICE_CHANGED',403);
    const ttl=Math.min(60000,expires(a.expiresAt)-now(),d.expiresAt-now());if(ttl<=0)fail('PUSH_CALL_REVOKED',403);
    const data={type:'incoming_call',protocol:'child-scoped-v1',callId,eventId:'call:'+callId,partnerId:subject(a.from),title:'Videollamada entrante',body:'Videollamada entrante',from:subject(a.from),callerId:subject(a.from),recipientId:to,callerName:'Autismo Amigo',expiresAt:String(expires(a.expiresAt))};
    const delivery=d.platform==='web'?{webpush:{headers:{Urgency:'high',TTL:String(Math.ceil(ttl/1000))}}}:{android:{priority:'high',ttl}};
    // Any rejection after invoking the sender is uncertain except a documented invalid-token result.
    let timer;try{await Promise.race([Promise.resolve().then(()=>sender.send({token:d.token,data,...delivery})),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Object.assign(new Error('PUSH_DELIVERY_UNKNOWN'),{code:'PUSH_DELIVERY_UNKNOWN'})),Math.min(senderTimeoutMs,ttl));})]);}catch(e){if(['messaging/registration-token-not-registered','messaging/invalid-registration-token'].includes(e?.code)){await store.remove(d);await store.finish({record:d,callId,state:'rejected'});continue;}try{await store.finish({record:d,callId,state:'unknown'});}catch{}uncertainCount++;continue;}finally{clearTimeout(timer);}
    try{await store.finish({record:d,callId,state:'delivered'});deliveredCount++;}catch{uncertainCount++;}
   }catch(e){if([400,401,403,404,409,410].includes(e?.status)){if(claimed)try{await store.finish({record:d,callId,state:'rejected'});}catch{}continue;}uncertainCount++;}
  }return {deliveredCount,uncertainCount};
 }
 return {register,unregister,deliver};
}
module.exports={createScopedPush};
