'use strict';
// SOURCE-PRESERVING PHASE-ONE POLICY. This is NOT a paid-plan entitlement check.
// Current routes/auth.routes.js: POST /meetings has checkSubscription() without
// a feature; current controller permits only DB therapists; the middleware's DB
// therapist branch bypasses subscription lookup. PUT/DELETE/GET have none.
// Existing socket calls authorize current contacts, not parent paid-plan state.
const {id,epochId}=require('../staged-child-chat/childChatCore.cjs');
const fail=(code='MEETING_VIDEO_POLICY_DENIED',status=403)=>{throw Object.assign(new Error(code),{code,status});};
const scopeOf=x=>({childId:id(x?.childId),epochId:epochId(x?.epochId),conversationId:id(x?.conversationId)});
const active=(row,role)=>row?.user_type===role&&row.status==='active'&&[1,'1'].includes(row.is_verified);
function createExistingMeetingVideoPolicy({core,readCurrentSession,authorizeAdminSchedule}={}){
 if(typeof core?.accessCurrentConversation!=='function'||typeof readCurrentSession!=='function'||authorizeAdminSchedule!==undefined&&typeof authorizeAdminSchedule!=='function')throw new TypeError('EXISTING_MEETING_VIDEO_POLICY_DEPENDENCIES_REQUIRED');
 async function actor(conn,claims,lock){
  await readCurrentSession(conn,claims,{lock});
  const [rows]=await conn.query('SELECT CAST(id AS CHAR) AS id,user_type,status,is_verified FROM users WHERE id=?'+(lock?' FOR UPDATE':''),[id(claims?.id)]);
  const a=rows[0];if(rows.length!==1||id(a.id)!==id(claims.id)||a.status!=='active'||![1,'1'].includes(a.is_verified))fail();return a;
 }
 return async function authorizeVideoPolicy(conn,input){
  // Dedicated active transaction is owned by the API/call service. No network,
  // cache, inferred role, fabricated JWT or subscription data is consulted.
  if(!conn||typeof conn.query!=='function')throw new TypeError('MEETING_ACTIVE_TRANSACTION_REQUIRED');
  if(!['schedule-create','schedule-update','call'].includes(input?.operation))fail('MEETING_VIDEO_POLICY_OPERATION_INVALID',400);
  const scope=scopeOf(input),parentId=id(input.parentId),therapistId=id(input.therapistId);
  const who=await actor(conn,input.claims,false),actorId=id(who.id),role=who.user_type;
  if(input.operation==='schedule-create'&&role!=='therapist')fail();
  if(input.operation==='call'&&!['parent','therapist'].includes(role))fail();
  const admin=['admin','superadmin','center_admin'].includes(role);
  if(admin){
   if(input.operation!=='schedule-update'||typeof authorizeAdminSchedule!=='function')fail('MEETING_ADMIN_SCOPE_REQUIRED');
   await actor(conn,input.claims,true); // Admin writer prefix, parent -> child -> therapist.
   const [parents]=await conn.query('SELECT CAST(id AS CHAR) AS id,user_type,status,is_verified FROM users WHERE id=? FOR UPDATE',[parentId]);
   const [children]=await conn.query('SELECT CAST(id AS CHAR) AS id,CAST(user_id AS CHAR) AS parent_id,CAST(assigned_therapist_id AS CHAR) AS therapist_id FROM client_profiles WHERE id=? FOR UPDATE',[scope.childId]);
   if(children.length!==1||String(children[0].parent_id)!==parentId||String(children[0].therapist_id)!==therapistId)fail();
   const [therapists]=await conn.query('SELECT CAST(id AS CHAR) AS id,user_type,status,is_verified FROM users WHERE id=? FOR UPDATE',[therapistId]);
   const users=[...parents,...therapists];
   if(!active(users.find(u=>id(u.id)===parentId),'parent')||!active(users.find(u=>id(u.id)===therapistId),'therapist'))fail();
   const [rows]=await conn.query(`SELECT CAST(cp.id AS CHAR) AS child_id,CAST(cp.user_id AS CHAR) AS parent_id,
    CAST(cp.assigned_therapist_id AS CHAR) AS therapist_id,h.epoch_id,CAST(e.child_id AS CHAR) AS epoch_child,
    CAST(e.parent_id AS CHAR) AS epoch_parent,CAST(e.therapist_id AS CHAR) AS epoch_therapist,e.archived_at,
    CAST(c.conversation_id AS CHAR) AS conversation_id,v.is_active
    FROM client_profiles cp JOIN aa_chat_assignment_heads h ON h.child_id=cp.id
    JOIN aa_chat_assignment_epochs e ON e.id=h.epoch_id JOIN aa_child_chat_conversations c ON c.epoch_id=e.id
    JOIN conversations v ON v.id=c.conversation_id WHERE cp.id=? FOR UPDATE`,[scope.childId]);
   const row=rows[0];if(rows.length!==1||id(row.child_id)!==scope.childId||id(row.parent_id)!==parentId||id(row.therapist_id)!==therapistId||
    row.epoch_id!==scope.epochId||id(row.epoch_child)!==scope.childId||id(row.epoch_parent)!==parentId||id(row.epoch_therapist)!==therapistId||
    row.archived_at!==null||id(row.conversation_id)!==scope.conversationId||![1,'1'].includes(row.is_active))fail();
   const locked=await actor(conn,input.claims,true);if(locked.user_type!==role)fail();
   if(await authorizeAdminSchedule(conn,{claims:input.claims,...scope,parentId,therapistId,actorId,actorRole:role,admin:true,operation:'update'})!==true)fail('MEETING_ADMIN_SCOPE_REQUIRED');
  }else{
   if(!['parent','therapist'].includes(role)||input.operation==='schedule-update'&&role!=='therapist')fail();
   const expectedActor=role==='parent'?parentId:therapistId,expectedRecipient=role==='parent'?therapistId:parentId;
   if(actorId!==expectedActor)fail();
   const allowed=await core.accessCurrentConversation(conn,{claims:input.claims,...scope});
   if(JSON.stringify(scopeOf(allowed))!==JSON.stringify(scope)||id(allowed.recipientId)!==expectedRecipient)fail();
   const locked=await actor(conn,input.claims,true);if(locked.user_type!==role)fail();
  }
  return true; // Affirmative only after concrete role/session/relationship checks.
 };
}
module.exports={createExistingMeetingVideoPolicy};
