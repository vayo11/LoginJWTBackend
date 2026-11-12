'use strict';
// Current DB authorization, not signature verification. Call only with claims
// already verified by the existing access-JWT middleware. No request body role.
const fail=(code,status)=>Object.assign(new Error(code),{code,status});
const id=value=>{if(typeof value==='number'&&Number.isSafeInteger(value))value=String(value);if(typeof value!=='string'||!/^[1-9]\d{0,9}$/.test(value)||BigInt(value)>2147483647n)throw fail('PHASE1_SESSION_INVALID',401);return value;};
function version(value){if(!Number.isSafeInteger(value)||value<0)throw fail('PHASE1_SESSION_INVALID',401);return value;}
function access(claims){
 if(!claims||typeof claims!=='object'||Array.isArray(claims)||!Number.isFinite(claims.exp)||claims.exp<=Date.now()/1000)throw fail('PHASE1_SESSION_INVALID',401);
 const key=id(claims.id);for(const field of ['sub','userId'])if(Object.hasOwn(claims,field)&&id(claims[field])!==key)throw fail('PHASE1_SESSION_INVALID',401);
 for(const field of ['purpose','token_use','token_type'])if(Object.hasOwn(claims,field)&&claims[field]!=='access')throw fail('PHASE1_SESSION_INVALID',401);
 return {id:key,version:version(Object.hasOwn(claims,'sv')?claims.sv:0)};
}
async function authorizePhase1Actor(conn,{source,parentId,claims,systemEvidence,lock}={}){
 if(lock!==true)throw fail('PHASE1_LOCK_REQUIRED',503);
 if(source==='payment_activation'&&!claims){
  if(systemEvidence?.type!=='verified_provider_order'||typeof systemEvidence.providerOrderId!=='string'||!systemEvidence.providerOrderId||systemEvidence.providerOrderId.length>100)throw fail('PHASE1_SYSTEM_EVIDENCE_REQUIRED',403);
  // Original provider verification must also have registered a connection-bound
  // proof in the protocol. A durable order row alone never authorizes a payment.
  const [orders]=await conn.query('SELECT CAST(user_id AS CHAR) AS parentId,culqi_order_id AS providerOrderId FROM payment_orders WHERE culqi_order_id = ? FOR UPDATE',[systemEvidence.providerOrderId]);
  if(orders.length!==1||id(orders[0].parentId)!==id(parentId)||orders[0].providerOrderId!==systemEvidence.providerOrderId)throw fail('PHASE1_SYSTEM_EVIDENCE_REQUIRED',403);
  return {kind:'system',userId:null};
 }
 const incoming=access(claims);
 const [users]=await conn.query('SELECT CAST(id AS CHAR) AS id,user_type,status,is_verified,CAST(metadata AS CHAR) AS metadata FROM users WHERE id = ? FOR UPDATE',[incoming.id]);
 const user=users[0];if(users.length!==1||id(user.id)!==incoming.id||user.status!=='active'||![1,'1'].includes(user.is_verified))throw fail('PHASE1_ACTOR_FORBIDDEN',403);
 let metadata;try{metadata=user.metadata===null?{}:JSON.parse(user.metadata);}catch{throw fail('PHASE1_SESSION_INVALID',401);}
 if(!metadata||typeof metadata!=='object'||Array.isArray(metadata)||version(Object.hasOwn(metadata,'auth_session_version')?metadata.auth_session_version:0)!==incoming.version)throw fail('PHASE1_SESSION_INVALID',401);
 access(claims); // Recheck expiry after the database/lock wait.
 if(source==='admin_legacy'){if(!['admin','superadmin'].includes(user.user_type))throw fail('ADMIN_REQUIRED',403);return {kind:'admin',userId:incoming.id};}
 if(!['payment_activation','api_subscription','login_quick_profile','subscription_cancellation'].includes(source)||user.user_type!=='parent'||incoming.id!==id(parentId))throw fail('PHASE1_ACTOR_FORBIDDEN',403);
 return {kind:'parent',userId:incoming.id};
}
module.exports={authorizePhase1Actor};
