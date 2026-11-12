'use strict';
// NOT INCLUDED IN READ-ONLY DEPLOY PAYLOAD. Requires a reviewed cross-service
// rollout, audited InnoDB schema, chat access policy, and real-engine tests.
const {randomUUID}=require('node:crypto');
const transaction=require('./assignmentTransaction.js');
const ROLES=new Set(['admin','superadmin']);
function fail(status,code){return Object.assign(new Error(code),{status,code});}
function id(v){if(typeof v!=='string'||!/^[1-9]\d{0,19}$/.test(v)||BigInt(v)>18446744073709551615n)throw fail(400,'INVALID_ASSIGNMENT');return v;}
function input(body){if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).sort().join(',')!=='childId,expectedEpochId,expectedTherapistId,therapistId')throw fail(400,'INVALID_ASSIGNMENT');return {childId:id(body.childId),therapistId:id(body.therapistId),expectedTherapistId:body.expectedTherapistId===null?null:id(body.expectedTherapistId),expectedEpochId:body.expectedEpochId===null?null:epoch(body.expectedEpochId)};}
function epoch(v){if(typeof v!=='string'||! /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v))throw fail(400,'INVALID_ASSIGNMENT');return v;}
function createAssignmentWriter({pool,authorize,guardTherapistAssignment,readiness,readAssignmentEpoch,rotateAssignmentEpoch,projectFamilyAssignmentMetadataV2}){
 // No environment-variable bypass: the deployment adapter is deliberately not
 // supplied. These prerequisites must be established before writing that adapter.
 if([readiness,readAssignmentEpoch,rotateAssignmentEpoch].some(x=>typeof x!=='function'))throw Error('REVIEWED_READINESS_REQUIRED');
 return async function assign(claims,body){
  const request=input(body);let c,transactionToken,started=false,discard=false,committed=false,commitAttempted=false;
  try{
   const actor=await authorize(claims,pool,false);if(!ROLES.has(actor?.user_type))throw fail(403,'ADMIN_REQUIRED');
   const ready=await readiness();if(ready?.writerProtocol!==1||ready?.auditSchema!==1||ready?.accessPolicy!==1||ready?.engineValidated!==true)throw fail(503,'ASSIGNMENT_SAFETY_PENDING');
   c=await pool.getConnection();transactionToken=await transaction.beginAssignmentTransaction(c);started=true;
   const currentActor=await authorize(claims,c,true);if(!ROLES.has(currentActor?.user_type))throw fail(403,'ADMIN_REQUIRED');
   const [[initial]]=await c.query('SELECT CAST(user_id AS CHAR) AS parentUserId FROM client_profiles WHERE id = ?',[request.childId]);
   if(!initial)throw fail(404,'CHILD_NOT_FOUND');
   const parentId=id(initial.parentUserId);
   const [[parent]]=await c.query("SELECT CAST(id AS CHAR) AS id,user_type,CAST(metadata AS CHAR) AS metadata FROM users WHERE id = ? FOR UPDATE",[parentId]);
   if(!parent||parent.user_type!=='parent')throw fail(409,'PARENT_SCOPE_UNAVAILABLE');
   let parentMeta;try{parentMeta=parent.metadata===null?{}:JSON.parse(parent.metadata);}catch{throw fail(409,'PARENT_SCOPE_UNAVAILABLE');}
   if(!parentMeta||typeof parentMeta!=='object'||Array.isArray(parentMeta))throw fail(409,'PARENT_SCOPE_UNAVAILABLE');
   // Lock only this family's children before entering any therapist mutex.
   const [siblings]=await c.query('SELECT CAST(id AS CHAR) AS id FROM client_profiles WHERE user_id = ? ORDER BY id FOR UPDATE',[parentId]);
   const result=await guardTherapistAssignment(c,request,transactionToken);
   if(result.parentUserId!==parentId)throw fail(409,'CHILD_CHANGED');
   const currentEpoch=await readAssignmentEpoch(c,request.childId);
   if(currentEpoch!==request.expectedEpochId)throw fail(409,'ASSIGNMENT_CHANGED');
   if(result.currentTherapistId!==request.expectedTherapistId)throw fail(409,'ASSIGNMENT_CHANGED');
   if(!result.changed){await transaction.rollbackAssignmentTransaction(c);started=false;transaction.releaseAssignmentConnection(c);c=null;return {success:true,changed:false};}
   // Multi-child projection is opt-in, never enabled by mere callback presence.
   const familyV2=ready.familyMetadataV2===true&&typeof projectFamilyAssignmentMetadataV2==='function';
   if(!Array.isArray(siblings)||!siblings.length||new Set(siblings.map(x=>x.id)).size!==siblings.length||!siblings.some(x=>x.id===request.childId))throw fail(409,'CHILD_CHANGED');
   if(!familyV2&&(siblings.length!==1||ready.familyMetadataV2===true))throw fail(409,'MULTI_CHILD_POLICY_PENDING');
   const [updated]=await c.query('UPDATE client_profiles SET assigned_therapist_id = ? WHERE id = ? AND assigned_therapist_id <=> ?',[request.therapistId,request.childId,request.expectedTherapistId]);
   if(updated.affectedRows!==1)throw fail(409,'ASSIGNMENT_CHANGED');
   if(familyV2){
    const projection=await projectFamilyAssignmentMetadataV2(c,{parentId,childId:request.childId,therapistId:request.therapistId});
    if(projection?.version!==2||projection.parentId!==parentId||projection.childCount!==siblings.length||!projection.assignments||typeof projection.assignments!=='object'||Array.isArray(projection.assignments)||Object.keys(projection.assignments).length!==siblings.length||siblings.some(x=>!Object.hasOwn(projection.assignments,x.id))||Object.values(projection.assignments).some(v=>v!==null&&(typeof v!=='string'||! /^[1-9]\d{0,9}$/.test(v)||Number(v)>2147483647))||projection.assignments[request.childId]!==request.therapistId)throw fail(409,'FAMILY_PROJECTION_NOT_SAVED');
   }else{
   const [projection]=await c.query("UPDATE users SET metadata = JSON_SET(COALESCE(metadata,JSON_OBJECT()),'$.assigned_therapist_id',?) WHERE id = ?",[request.therapistId,parentId]);
   if(projection.affectedRows!==1)throw fail(409,'PARENT_SCOPE_UNAVAILABLE');
   const [[verified]]=await c.query("SELECT JSON_UNQUOTE(JSON_EXTRACT(metadata,'$.assigned_therapist_id')) AS therapistId FROM users WHERE id = ?",[parentId]);
   if(verified?.therapistId!==request.therapistId)throw fail(409,'PARENT_SCOPE_UNAVAILABLE');
   }
   await rotateAssignmentEpoch(c,{childId:request.childId,parentId,previousTherapistId:request.expectedTherapistId,therapistId:request.therapistId});
   const operationId=randomUUID();
   await c.query('INSERT INTO aa_therapist_assignment_audit (operation_id,child_id,actor_user_id,previous_therapist_id,new_therapist_id,source) VALUES (?,?,?,?,?,?)',[operationId,request.childId,String(currentActor.id),request.expectedTherapistId,request.therapistId,'admin']);
   // Current actor/session check again before commit; lock held throughout.
   const finalActor=await authorize(claims,c,true);if(!ROLES.has(finalActor?.user_type))throw fail(403,'ADMIN_REQUIRED');
   commitAttempted=true;await transaction.commitAssignmentTransaction(c,transactionToken);committed=true;started=false;
   return {success:true,changed:true,assignmentId:request.childId,operationId};
  }catch(e){
   // COMMIT rejection is not proof of rollback. Discard this connection and
   // resolve the durable operation separately; do not send any further SQL.
   if(commitAttempted&&!committed){discard=true;transaction.discardAssignmentTransaction(c);throw fail(503,'ASSIGNMENT_OUTCOME_UNCERTAIN');}
   if(started&&c)try{await transaction.rollbackAssignmentTransaction(c);}catch{discard=true;transaction.discardAssignmentTransaction(c);}
   // A failed COMMIT may have committed; callers must reread, never auto-retry.
   throw fail([400,401,403,404,409].includes(e?.status)?e.status:503,e?.code&&/^[A-Z_]+$/.test(e.code)?e.code:'ASSIGNMENT_OUTCOME_UNCERTAIN');
  }finally{if(c&&!discard)transaction.releaseAssignmentConnection(c);}
 };
}
module.exports={createAssignmentWriter,input};
