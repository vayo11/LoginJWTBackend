'use strict';
const {createHash}=require('node:crypto');
const {id,epochId}=require('../staged-child-chat/childChatCore.cjs');
const PREFIX='autismo:meeting-notices:scoped:v1:';
// Durable, conservative deduplication. No TTL: an uncertain provider outcome is
// never blindly replayed tomorrow. Retention needs a separately reviewed job.
const claimScript="local x=redis.call('GET',KEYS[1]);if x then return x end;redis.call('SET',KEYS[1],'pending');return 'claimed'";
const finishScript="local x=redis.call('GET',KEYS[1]);if x=='pending' then redis.call('SET',KEYS[1],ARGV[1]);return ARGV[1] end;return x";
function createSocketMeetingDelivery({store,redis,sender,authorizeDevice,now=Date.now,timeoutMs=5000}){
 if(typeof store?.list!=='function'||typeof store?.isCurrent!=='function'||typeof redis?.eval!=='function'||typeof sender?.send!=='function'||typeof authorizeDevice!=='function')throw Error('SCOPED_NOTICE_SOCKET_DEPENDENCIES_REQUIRED');
 const key=(n,d)=>PREFIX+id(n.notificationId)+':'+id(d.userId)+':'+d.sessionVersion+':'+createHash('sha256').update(d.token).digest('hex');
 function valid(d,to){return d?.version===1&&d.userId===to&&Number.isSafeInteger(d.sessionVersion)&&d.sessionVersion>=0&&Number.isSafeInteger(d.expiresAt)&&d.expiresAt>now()&&['web','android'].includes(d.platform)&&['parents','therapists'].includes(d.appKey)&&typeof d.token==='string'&&d.token.length>=20&&d.token.length<=4096&&!/[\x00-\x20]/.test(d.token);}
 async function sendDevice(n){const to=id(n.to),nid=id(n.notificationId);epochId(n.deviceRevision);if(!['meeting_changed','meeting_reminder'].includes(n.type))throw Error('SCOPED_NOTICE_INVALID');
 const records=await store.list(to);if(!Array.isArray(records)||records.length>8)throw Error('SCOPED_NOTICE_REGISTRY_INVALID');
 const matches=records.filter(d=>valid(d,to)&&d.revision===n.deviceRevision&&d.sessionVersion===n.deviceSessionVersion&&d.expiresAt===n.deviceExpiresAt&&d.appKey===(n.type==='meeting_changed'?'parents':'therapists'));
 if(matches.length!==1)return {state:'rejected'};const d=matches[0];if(!await store.isCurrent(d))return {state:'rejected'};
 const k=key(n,d),state=await redis.eval(claimScript,{keys:[k],arguments:[]});if(state!=='claimed')return {state:state==='delivered'?'delivered':['unknown','pending'].includes(state)?'unknown':'rejected'};
 if(!await store.isCurrent(d)||d.expiresAt<=now()){await redis.eval(finishScript,{keys:[k],arguments:['rejected']});return {state:'rejected'};}
 let timer;try{const ttl=Math.min(60000,d.expiresAt-now());const data={type:n.type,notificationId:nid,recipientId:to,title:n.type==='meeting_reminder'?'Recordatorio de reunión':'Actualización de reunión',body:'Revisa Reuniones para ver los detalles.'};
 const delivery=d.platform==='web'?{webpush:{headers:{TTL:String(Math.ceil(ttl/1000))}}}:{android:{priority:'high',ttl}};
 await Promise.race([Promise.resolve().then(()=>sender.send({token:d.token,data,...delivery})),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('SCOPED_NOTICE_DELIVERY_UNKNOWN')),Math.min(timeoutMs,ttl));})]);
 await redis.eval(finishScript,{keys:[k],arguments:['delivered']});return {state:'delivered'};
 }catch(e){const invalid=['messaging/registration-token-not-registered','messaging/invalid-registration-token'].includes(e?.code);try{await redis.eval(finishScript,{keys:[k],arguments:[invalid?'rejected':'unknown']});if(invalid)await store.remove(d);}catch{}return {state:invalid?'rejected':'unknown'};}finally{clearTimeout(timer);}}
 async function orchestrate(n){const to=id(n.to);id(n.notificationId);const records=await store.list(to);if(!Array.isArray(records)||records.length>8)throw Error('SCOPED_NOTICE_REGISTRY_INVALID');let deliveredCount=0,uncertainCount=0;
 for(const d of records){if(!valid(d,to))continue;epochId(d.revision);try{const result=await authorizeDevice({notificationId:id(n.notificationId),to,lease:n.lease,deviceSessionVersion:d.sessionVersion,deviceExpiresAt:d.expiresAt,deviceRevision:d.revision});if(result?.state==='delivered')deliveredCount++;else if(result?.state!=='rejected')uncertainCount++;}catch(e){if(![400,401,403,404,409,410].includes(e?.status))uncertainCount++;}}
 return {deliveredCount,uncertainCount};}
 async function handleNotice(n){if(n?.protocol==='scoped-meeting-v1')return {handled:true,...await orchestrate(n)};if(n?.protocol==='scoped-meeting-device-v1')return {handled:true,...await sendDevice(n)};return {handled:false};}
 return {handleNotice};
}
module.exports={createSocketMeetingDelivery,claimScript,finishScript,PREFIX};
