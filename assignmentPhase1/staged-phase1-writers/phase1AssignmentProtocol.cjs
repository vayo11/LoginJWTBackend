'use strict';
// STAGED PHASE 1 ONLY. One child per parent; existing plans/scalar projection.
// No database driver, app startup, provider call, schema execution or true gate.
const {randomUUID}=require('node:crypto');
const {readinessState}=require('../staged-assignment-api/assignmentApi.cjs');
const transaction=require('../staged-write/assignmentTransaction.js');
const SOURCES=new Set(['payment_activation','api_subscription','login_quick_profile','admin_legacy','subscription_cancellation']);
const fail=(code,status=409)=>Object.assign(new Error(code),{code,status});
function id(value){if(typeof value==='number'&&Number.isSafeInteger(value))value=String(value);if(typeof value!=='string'||!/^[1-9]\d{0,9}$/.test(value)||BigInt(value)>2147483647n)throw fail('PHASE1_INVALID_ID',400);return value;}
const nullable=value=>value===null?null:id(value);
const uuid=value=>typeof value==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value);
function createPhase1AssignmentProtocol({readiness,authorizeActor,assertCohortReady,guardTherapistAssignment,readAssignmentEpoch,rotateAssignmentEpoch,appendAudit,operationId=randomUUID}={}){
  if([readiness,authorizeActor,assertCohortReady,guardTherapistAssignment,readAssignmentEpoch,rotateAssignmentEpoch,appendAudit,operationId].some(fn=>typeof fn!=='function'))throw new TypeError('PHASE1_REVIEWED_ADAPTERS_REQUIRED');
  const contexts=new WeakMap(),owners=new WeakMap(),discarded=new WeakSet(),verifiedPayments=new WeakMap();
  async function ready(){if(!readinessState(await readiness()).enabled)throw fail('PHASE1_SAFETY_PENDING',503);}
  function context(conn,token){const c=contexts.get(token);if(!c||c.conn!==conn||discarded.has(conn)||!owners.get(conn)?.has(token))throw fail('PHASE1_CONTEXT_INVALID',503);return c;}
  async function actor(conn,c){
    const who=await authorizeActor(conn,{source:c.source,parentId:c.parentId,claims:c.claims,systemEvidence:c.systemEvidence,lock:true});
    const kind=c.source==='admin_legacy'?'admin':c.source==='payment_activation'&&!c.claims?'system':'parent';
    if(who?.kind!==kind)throw fail('PHASE1_ACTOR_FORBIDDEN',403);
    const userId=kind==='system'?who.userId:id(who.userId);
    if(kind==='system'){if(userId!==null||c.systemEvidence?.type!=='verified_provider_order'||typeof c.systemEvidence.providerOrderId!=='string'||
      verifiedPayments.get(conn)?.get(c.systemEvidence.providerOrderId)!==c.parentId)throw fail('PHASE1_SYSTEM_EVIDENCE_REQUIRED',403);}
    else if(kind==='parent'&&userId!==c.parentId)throw fail('PHASE1_ACTOR_FORBIDDEN',403);
    if(c.actor&&(who.kind!==c.actor.kind||userId!==c.actor.userId))throw fail('PHASE1_ACTOR_CHANGED',403);
    return {kind:who.kind,userId};
  }
  async function family(conn,parentId,{allowEmpty=false}={}){
    const [parents]=await conn.query('SELECT CAST(id AS CHAR) AS id,user_type,status,is_verified,CAST(metadata AS CHAR) AS metadata FROM users WHERE id = ? FOR UPDATE',[parentId]);
    const parent=parents[0];if(parents.length!==1||id(parent.id)!==parentId||parent.user_type!=='parent'||parent.status!=='active'||![1,'1'].includes(parent.is_verified))throw fail('PHASE1_PARENT_UNAVAILABLE');
    let metadata;try{metadata=parent.metadata===null?{}:JSON.parse(parent.metadata);}catch{throw fail('PHASE1_METADATA_INVALID');}
    if(!metadata||typeof metadata!=='object'||Array.isArray(metadata))throw fail('PHASE1_METADATA_INVALID');
    const [children]=await conn.query('SELECT CAST(id AS CHAR) AS id, CAST(user_id AS CHAR) AS parent_id, CAST(assigned_therapist_id AS CHAR) AS therapist_id FROM client_profiles WHERE user_id = ? ORDER BY id FOR UPDATE',[parentId]);
    if(!Array.isArray(children)||children.length!==1&&!(allowEmpty&&children.length===0))throw fail('PHASE1_EXACTLY_ONE_CHILD_REQUIRED');
    if(!children.length)return null;
    const child=children[0];if(id(child.parent_id)!==parentId)throw fail('PHASE1_CHILD_CHANGED');
    return {childId:id(child.id),parentId,therapistId:nullable(child.therapist_id)};
  }
  async function cohort(conn,c,targetTherapistId,operation){
    if(c.noAssignment){
      if(await assertCohortReady(conn,{parentId:c.parentId,childId:null,therapistId:null,epochId:null,targetTherapistId:null,source:c.source,operation,noAssignment:true,newChild:false})!==true)throw fail('PHASE1_COHORT_NOT_READY',503);
      return;
    }
    // Independently prove the actual epoch/mapping tuple. A deployment closure
    // callback cannot turn a missing/inactive/mismatched mapping into readiness.
    const [rows]=await conn.query('SELECT h.epoch_id AS epochId,CAST(e.child_id AS CHAR) AS childId,CAST(e.parent_id AS CHAR) AS parentId,CAST(e.therapist_id AS CHAR) AS therapistId,e.archived_at AS archivedAt,m.epoch_id AS mappingEpochId,CAST(m.conversation_id AS CHAR) AS conversationId,CAST(v.id AS CHAR) AS mappedConversationId,v.is_active AS conversationActive FROM aa_chat_assignment_heads h LEFT JOIN aa_chat_assignment_epochs e ON e.id = h.epoch_id LEFT JOIN aa_child_chat_conversations m ON m.epoch_id = e.id LEFT JOIN conversations v ON v.id = m.conversation_id WHERE h.child_id = ? FOR UPDATE',[c.childId]);
    if(c.createdChild&&c.expectedEpochId===null){if(rows.length!==0)throw fail('PHASE1_COHORT_NOT_READY',503);}
    else {
      const r=rows[0];if(rows.length!==1||r.epochId!==c.expectedEpochId||id(r.childId)!==c.childId||id(r.parentId)!==c.parentId||nullable(r.therapistId)!==c.currentTherapistId||r.archivedAt!==null)throw fail('PHASE1_COHORT_NOT_READY',503);
      if(c.currentTherapistId===null){if(r.mappingEpochId!==null||r.conversationId!==null||r.mappedConversationId!==null||r.conversationActive!==null)throw fail('PHASE1_COHORT_NOT_READY',503);}
      else if(r.mappingEpochId!==c.expectedEpochId||id(r.conversationId)!==id(r.mappedConversationId)||![1,'1'].includes(r.conversationActive))throw fail('PHASE1_COHORT_NOT_READY',503);
    }
    if(await assertCohortReady(conn,{parentId:c.parentId,childId:c.childId,therapistId:c.currentTherapistId,epochId:c.expectedEpochId,targetTherapistId,source:c.source,operation,newChild:c.createdChild===true})!==true)throw fail('PHASE1_COHORT_NOT_READY',503);
  }
  async function scalarSnapshot(conn,parentId){
    const [rows]=await conn.query('SELECT CAST(metadata AS CHAR) AS metadata FROM users WHERE id = ?',[parentId]);
    let metadata;try{metadata=rows.length===1?(rows[0].metadata===null?{}:JSON.parse(rows[0].metadata)):null;}catch{throw fail('PHASE1_METADATA_INVALID');}
    if(!metadata||typeof metadata!=='object'||Array.isArray(metadata))throw fail('PHASE1_METADATA_INVALID');
    return JSON.stringify([Object.hasOwn(metadata,'assigned_therapist_id'),metadata.assigned_therapist_id]);
  }
  async function capture(conn,{parentId,source,claims,systemEvidence,allowNewChild=false,allowZeroChild=false}={}){
    transaction.requireAssignmentTransaction(conn,transaction.currentAssignmentTransaction(conn));
    if(!SOURCES.has(source)||allowNewChild&&source!=='login_quick_profile'||allowZeroChild&&!['payment_activation','api_subscription','subscription_cancellation'].includes(source))throw fail('PHASE1_SOURCE_INVALID',400);
    await ready();const c={conn,parentId:id(parentId),source,claims,systemEvidence,createdChild:false,applied:false};
    c.actor=await actor(conn,c);
    const child=await family(conn,c.parentId,{allowEmpty:allowNewChild||allowZeroChild});
    c.childId=child?.childId??null;c.currentTherapistId=child?.therapistId??null;
    c.expectedEpochId=child?await readAssignmentEpoch(conn,child.childId):null;
    if(child&&!uuid(c.expectedEpochId))throw fail('PHASE1_BOOTSTRAP_REQUIRED',503);
    c.mayCreate=allowNewChild&&!child;
    c.noAssignment=allowZeroChild&&!child;
    if(c.noAssignment)c.scalarSnapshot=await scalarSnapshot(conn,c.parentId);
    const token=Object.freeze(Object.fromEntries(['childId','parentId','currentTherapistId','expectedEpochId','noAssignment'].map(key=>[key,c[key]])));
    contexts.set(token,c);if(!owners.has(conn))owners.set(conn,new Set());owners.get(conn).add(token);
    if(child||c.noAssignment)await cohort(conn,c,c.currentTherapistId,'capture');
    return token;
  }
  async function captureByChild(conn,{childId,claims}={}){
    const [rows]=await conn.query('SELECT CAST(user_id AS CHAR) AS parentUserId FROM client_profiles WHERE id = ?',[id(childId)]);
    if(rows.length!==1)throw fail('PHASE1_CHILD_NOT_FOUND',404);
    const token=await capture(conn,{parentId:rows[0].parentUserId,source:'admin_legacy',claims});
    if(token.childId!==id(childId))throw fail('PHASE1_CHILD_CHANGED');return token;
  }
  function recordVerifiedPayment(conn,{providerOrderId,parentId,paid,simulated}={}){
    // Only the transformed server reconcile function calls this, immediately
    // after its existing trusted provider verify() returns paid. Never HTTP data.
    if(paid!==true||simulated!==false||typeof providerOrderId!=='string'||!providerOrderId||providerOrderId.length>100||discarded.has(conn))throw fail('PHASE1_SYSTEM_EVIDENCE_REQUIRED',403);
    if(!verifiedPayments.has(conn))verifiedPayments.set(conn,new Map());
    verifiedPayments.get(conn).set(providerOrderId,id(parentId));
  }
  async function bindProfileChild(conn,token,{childId,created}={}){
    const c=context(conn,token);if(c.source!=='login_quick_profile'||typeof created!=='boolean')throw fail('PHASE1_PROFILE_PROOF_INVALID');
    const child=await family(conn,c.parentId);
    if(child.childId!==id(childId))throw fail('PHASE1_CHILD_CHANGED');
    if(created){
      if(!c.mayCreate||c.childId!==null||child.therapistId!==null||await readAssignmentEpoch(conn,child.childId)!==null)throw fail('PHASE1_PROFILE_PROOF_INVALID');
      c.childId=child.childId;c.createdChild=true;
    }else if(c.mayCreate||c.childId!==child.childId||c.currentTherapistId!==child.therapistId)throw fail('PHASE1_CHILD_CHANGED');
    await cohort(conn,c,c.currentTherapistId,'profile_bound');
  }
  async function profileSubscriptionState(conn,token,{asOf}={}){
    const c=context(conn,token);
    const asOfDate=typeof asOf==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(asOf)?new Date(asOf+'T00:00:00Z'):null;
    if(c.source!=='login_quick_profile'||!c.childId||!asOfDate||!Number.isFinite(asOfDate.getTime())||asOfDate.toISOString().slice(0,10)!==asOf)throw fail('PHASE1_PROFILE_BUSINESS_INVALID',400);
    const child=await family(conn,c.parentId);if(child.childId!==c.childId)throw fail('PHASE1_CHILD_CHANGED');
    // Parent lock is already held by capture, before profile or billing writes.
    // Include cancelled/expired records and API1's English active alias. The old
    // Login filtered read would miss both and manufacture a new 30-day grant.
    const [rows]=await conn.query("SELECT CAST(s.id AS CHAR) AS id,s.estado,s.cancel_at_period_end,s.billing_cycle,DATE_FORMAT(s.fecha_inicio,'%Y-%m-%d') AS start_date,DATE_FORMAT(s.fecha_fin,'%Y-%m-%d') AS end_date,CAST(s.terms_accepted AS CHAR) AS terms_accepted,sp.code AS planCode FROM subscriptions s LEFT JOIN subscription_plans sp ON sp.id = s.plan_id WHERE s.user_id = ? ORDER BY CASE WHEN s.estado IN ('trial','activa','active') AND s.fecha_inicio <= ? AND s.fecha_fin >= ? THEN 0 ELSE 1 END,s.created_at DESC,s.id DESC FOR UPDATE",[c.parentId,asOf,asOf]);
    if(!Array.isArray(rows))throw fail('PHASE1_PROFILE_BUSINESS_INVALID',503);
    const unspentRegistrationTrial=rows.length===1&&rows[0].estado==='trial'&&[0,'0'].includes(rows[0].cancel_at_period_end)&&(()=>{try{const terms=rows[0].terms_accepted===null?{}:JSON.parse(rows[0].terms_accepted);return terms&&typeof terms==='object'&&!Array.isArray(terms)&&terms.accepted===false&&!Object.hasOwn(terms,'paymentOrderId');}catch{return false;}})();
    const row=rows[0]||null;
    const subscription=row?{...row,estado:row.estado==='active'?'activa':row.estado,planCode:typeof row.planCode==='string'?row.planCode.toLowerCase():null}:null;
    const active=subscription&&['trial','activa'].includes(subscription.estado)&&typeof subscription.start_date==='string'&&typeof subscription.end_date==='string'&&subscription.start_date<=asOf&&subscription.end_date>=asOf;
    const result={allowNativeGrant:rows.length===0||unspentRegistrationTrial,subscription,mayAssign:!!(active&&subscription.planCode==='therapist')};
    c.profileAsOf=asOf;c.profileMayAssign=result.mayAssign;return result;
  }
  async function cancelAssignment(conn,token){
    const c=context(conn,token);if(c.source!=='subscription_cancellation')throw fail('PHASE1_SOURCE_INVALID',400);
    if(!c.noAssignment)return assign(conn,token,{therapistId:null});
    await ready();if(await family(conn,c.parentId,{allowEmpty:true})!==null)throw fail('ASSIGNMENT_CHANGED');
    // Explicit cancellation intent retains the original scalar removal. This is
    // not a conclusion from zero children, and creates no assignment audit.
    await scalar(conn,c,null);c.scalarSnapshot=await scalarSnapshot(conn,c.parentId);
    return {changed:false,noAssignment:true,childId:null,therapistId:null,epochId:null};
  }
  async function scalar(conn,c,therapistId){
    const [result]=therapistId===null?
      await conn.query("UPDATE users SET metadata = JSON_REMOVE(COALESCE(metadata,JSON_OBJECT()),'$.assigned_therapist_id') WHERE id = ?",[c.parentId]):
      await conn.query("UPDATE users SET metadata = JSON_SET(COALESCE(metadata,JSON_OBJECT()),'$.assigned_therapist_id',?) WHERE id = ?",[therapistId,c.parentId]);
    if(!result||![0,1].includes(result.affectedRows))throw fail('PHASE1_METADATA_NOT_SAVED');
    await verifyScalar(conn,c,therapistId);
  }
  async function verifyScalar(conn,c,therapistId){
    const [rows]=await conn.query("SELECT JSON_UNQUOTE(JSON_EXTRACT(metadata,'$.assigned_therapist_id')) AS therapistId FROM users WHERE id = ?",[c.parentId]);
    if(rows.length!==1||nullable(rows[0].therapistId)!==therapistId)throw fail('PHASE1_METADATA_NOT_SAVED');
  }
  async function assign(conn,token,{therapistId,expectedTherapistId,expectedEpochId}={}){
    const c=context(conn,token),next=nullable(therapistId);await ready();
    if(c.noAssignment)throw fail('PHASE1_NO_ASSIGNMENT_SCOPE');
    if(c.source==='login_quick_profile'&&next!==null&&c.profileMayAssign!==true)throw fail('PHASE1_PROFILE_ENTITLEMENT_REQUIRED');
    if(next===null&&c.source!=='subscription_cancellation'&&!c.createdChild)throw fail('PHASE1_UNASSIGNMENT_NOT_REQUESTED');
    if(expectedTherapistId!==undefined&&nullable(expectedTherapistId)!==c.currentTherapistId||expectedEpochId!==undefined&&expectedEpochId!==c.expectedEpochId)throw fail('ASSIGNMENT_CHANGED');
    const child=await family(conn,c.parentId);
    if(child.childId!==c.childId||child.therapistId!==c.currentTherapistId)throw fail('ASSIGNMENT_CHANGED');
    if(next!==null){const guard=await guardTherapistAssignment(conn,{childId:c.childId,therapistId:next},transaction.currentAssignmentTransaction(conn));if(guard.parentUserId!==c.parentId||guard.currentTherapistId!==c.currentTherapistId)throw fail('ASSIGNMENT_CHANGED');}
    else await transaction.lockAssignmentTherapists(conn,transaction.currentAssignmentTransaction(conn),[c.currentTherapistId]);
    const currentEpoch=await readAssignmentEpoch(conn,c.childId);
    if(currentEpoch!==c.expectedEpochId||currentEpoch===null&&!c.createdChild)throw fail('ASSIGNMENT_CHANGED');
    await cohort(conn,c,next,'write');
    const changed=next!==c.currentTherapistId,bootstrap=c.createdChild&&currentEpoch===null;
    if(!changed&&!bootstrap){await verifyScalar(conn,c,next);return {changed:false,childId:c.childId,therapistId:next,epochId:currentEpoch};}
    if(changed){const [updated]=await conn.query('UPDATE client_profiles SET assigned_therapist_id = ? WHERE id = ? AND user_id = ? AND assigned_therapist_id <=> ?',[next,c.childId,c.parentId,c.currentTherapistId]);if(updated.affectedRows!==1)throw fail('ASSIGNMENT_CHANGED');}
    await scalar(conn,c,next);
    const rotated=await rotateAssignmentEpoch(conn,{childId:c.childId,parentId:c.parentId,previousTherapistId:c.currentTherapistId,therapistId:next,bootstrap});
    if(!uuid(rotated?.epochId)||rotated.epochId===currentEpoch)throw fail('PHASE1_EPOCH_NOT_SAVED');
    const operation=operationId();if(!uuid(operation))throw fail('PHASE1_OPERATION_INVALID',503);
    await appendAudit(conn,{operationId:operation,childId:c.childId,parentId:c.parentId,actorUserId:c.actor.userId,actorKind:c.actor.kind,
      previousTherapistId:c.currentTherapistId,newTherapistId:next,previousEpochId:currentEpoch,newEpochId:rotated.epochId,source:c.source,kind:bootstrap?'bootstrap':'assignment'});
    c.currentTherapistId=next;c.expectedEpochId=rotated.epochId;c.applied=true;
    return {changed,childId:c.childId,therapistId:next,epochId:rotated.epochId,operationId:operation};
  }
  async function ensureEpoch(conn,token){const c=context(conn,token);if(c.createdChild&&c.expectedEpochId===null)return assign(conn,token,{therapistId:c.currentTherapistId});return {changed:false,childId:c.childId,therapistId:c.currentTherapistId,epochId:c.expectedEpochId};}
  async function finish(conn){
    for(const token of owners.get(conn)||[]){const c=context(conn,token);await ready();await actor(conn,c);const child=await family(conn,c.parentId,{allowEmpty:c.noAssignment});
      if(c.noAssignment){if(child!==null||await scalarSnapshot(conn,c.parentId)!==c.scalarSnapshot)throw fail('ASSIGNMENT_CHANGED');await cohort(conn,c,null,'commit');continue;}
      await transaction.lockAssignmentTherapists(conn,transaction.currentAssignmentTransaction(conn),[c.currentTherapistId]);
      if(c.source==='login_quick_profile'&&c.profileAsOf){const business=await profileSubscriptionState(conn,token,{asOf:c.profileAsOf});if(c.applied&&c.currentTherapistId!==null&&!business.mayAssign)throw fail('PHASE1_PROFILE_ENTITLEMENT_REQUIRED');}
      if(child.childId!==c.childId||child.therapistId!==c.currentTherapistId||await readAssignmentEpoch(conn,c.childId)!==c.expectedEpochId||!uuid(c.expectedEpochId))throw fail('ASSIGNMENT_CHANGED');
      await verifyScalar(conn,c,c.currentTherapistId);await cohort(conn,c,c.currentTherapistId,'commit');}
  }
  function clear(conn){for(const token of owners.get(conn)||[])contexts.delete(token);owners.delete(conn);verifiedPayments.delete(conn);}
  function discard(conn){if(!conn||discarded.has(conn))return;discarded.add(conn);clear(conn);transaction.discardAssignmentTransaction(conn);}
  async function begin(conn){try{return await transaction.beginAssignmentTransaction(conn);}catch(error){if(transaction.isAssignmentConnectionDiscarded(conn)){discarded.add(conn);clear(conn);}throw error;}}
  async function commit(conn){if(discarded.has(conn)||transaction.isAssignmentConnectionDiscarded(conn))throw fail('PHASE1_OUTCOME_UNCERTAIN',503);await finish(conn);try{const token=transaction.currentAssignmentTransaction(conn);if(token)await transaction.commitAssignmentTransaction(conn,token);else await conn.commit();clear(conn);}catch{discard(conn);throw fail('PHASE1_OUTCOME_UNCERTAIN',503);}}
  async function rollback(conn){if(!conn||discarded.has(conn))return;try{await transaction.rollbackAssignmentTransaction(conn);clear(conn);}catch(error){discard(conn);throw error;}}
  function release(conn){if(conn&&!discarded.has(conn))transaction.releaseAssignmentConnection(conn);}
  return Object.freeze({begin,capture,captureByChild,recordVerifiedPayment,bindProfileChild,profileSubscriptionState,cancelAssignment,assign,ensureEpoch,finish,commit,rollback,release,discard});
}
// Actual SQL adapter, deliberately not the incompatible admin-only audit table.
// Required schema contract is documented; no migration is supplied/executed.
async function appendPhase1Audit(conn,event){
  const [result]=await conn.query('INSERT INTO aa_phase1_assignment_audit (operation_id,child_id,parent_id,actor_user_id,actor_kind,previous_therapist_id,new_therapist_id,previous_epoch_id,new_epoch_id,source,event_kind) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
    [event.operationId,event.childId,event.parentId,event.actorUserId,event.actorKind,event.previousTherapistId,event.newTherapistId,event.previousEpochId,event.newEpochId,event.source,event.kind]);
  if(result.affectedRows!==1)throw fail('PHASE1_AUDIT_NOT_SAVED',503);
}
module.exports={createPhase1AssignmentProtocol,appendPhase1Audit};
