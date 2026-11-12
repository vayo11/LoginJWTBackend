'use strict';
// STAGED ONLY: not imported by any live route. All methods require one active
// transaction connection. Caller commits only after protected reads/writes finish.
const {randomUUID}=require('node:crypto');
const fail=(code,status=403)=>{throw Object.assign(new Error(code),{code,status});};
function id(value){const v=typeof value==='number'&&Number.isSafeInteger(value)?String(value):value;if(typeof v!=='string'||! /^[1-9]\d{0,19}$/.test(v)||BigInt(v)>18446744073709551615n)fail('INVALID_ID',400);return v;}
function epochId(v){if(typeof v!=='string'||! /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v))fail('INVALID_EPOCH',400);return v;}
const nullableId=v=>v===null?null:id(v);
function createChildChatCore({readCurrentSession,uuid=randomUUID}={}){
 if(typeof readCurrentSession!=='function')throw new TypeError('Current verified session validator is mandatory');
 async function actor(conn,claims,roles){
  // Adapter must validate verified JWT purpose/expiry/version against current DB.
  await readCurrentSession(conn,claims,{lock:true});
  const [rows]=await conn.query('SELECT CAST(id AS CHAR) AS id, user_type, status, is_verified FROM users WHERE id = ? FOR UPDATE',[id(claims.id)]);
  const row=rows[0];if(rows.length!==1||id(row.id)!==id(claims.id)||row.status!=='active'||Number(row.is_verified)!==1||!roles.includes(row.user_type))fail('CHAT_ACTOR_FORBIDDEN');return row;
 }
 async function child(conn,childId){const [rows]=await conn.query('SELECT CAST(id AS CHAR) AS id, CAST(user_id AS CHAR) AS parent_id, CAST(assigned_therapist_id AS CHAR) AS therapist_id FROM client_profiles WHERE id = ? FOR UPDATE',[id(childId)]);if(rows.length!==1)fail('CHAT_CHILD_NOT_FOUND',404);return {...rows[0],id:id(rows[0].id),parent_id:id(rows[0].parent_id),therapist_id:nullableId(rows[0].therapist_id)};}
 async function head(conn,childId){const [rows]=await conn.query('SELECT e.id, CAST(e.child_id AS CHAR) AS child_id, CAST(e.parent_id AS CHAR) AS parent_id, CAST(e.therapist_id AS CHAR) AS therapist_id, e.archived_at FROM aa_chat_assignment_heads h JOIN aa_chat_assignment_epochs e ON e.id = h.epoch_id WHERE h.child_id = ? FOR UPDATE',[id(childId)]);return rows[0]||null;}
 async function mapped(conn,eid){const [rows]=await conn.query('SELECT CAST(conversation_id AS CHAR) AS conversation_id FROM aa_child_chat_conversations WHERE epoch_id = ? FOR UPDATE',[epochId(eid)]);return rows[0]?id(rows[0].conversation_id):null;}
 async function readAssignmentEpoch(conn,childId){
  const current=await child(conn,childId),active=await head(conn,current.id);
  if(!active)return null;
  if(active.archived_at!==null||id(active.child_id)!==current.id||id(active.parent_id)!==current.parent_id||nullableId(active.therapist_id)!==current.therapist_id)fail('CHAT_EPOCH_CONFLICT',409);
  return epochId(active.id);
 }
 async function rotateAssignmentEpoch(conn,{childId,parentId,previousTherapistId,therapistId,bootstrap=false}){
  const current=await child(conn,childId),previous=nullableId(previousTherapistId),next=nullableId(therapistId),parent=id(parentId);
  if(current.parent_id!==parent||current.therapist_id!==next)fail('ASSIGNMENT_UPDATE_MISMATCH',409);
  const old=await head(conn,current.id);
  if(!old&&!bootstrap)fail('CHAT_BOOTSTRAP_REQUIRED',409);
  if(old&&(id(old.child_id)!==current.id||id(old.parent_id)!==parent||nullableId(old.therapist_id)!==previous||old.archived_at!==null))fail('CHAT_EPOCH_CONFLICT',409);
  if(old&&previous===next)return {changed:false,epochId:old.id,conversationId:await mapped(conn,old.id)};
  if(old){await conn.query('UPDATE aa_chat_assignment_epochs SET archived_at = CURRENT_TIMESTAMP(3) WHERE id = ? AND archived_at IS NULL',[old.id]);const oldConversation=await mapped(conn,old.id);if(oldConversation)await conn.query('UPDATE conversations SET is_active = 0 WHERE id = ?',[oldConversation]);}
  const eid=epochId(uuid());await conn.query('INSERT INTO aa_chat_assignment_epochs (id, child_id, parent_id, therapist_id) VALUES (?, ?, ?, ?)',[eid,current.id,parent,next]);
  let conversationId=null;
  if(next!==null){const [result]=await conn.query("INSERT INTO conversations (tipo, creado_por_id, titulo, participants, is_active) VALUES ('individual', ?, ?, ?, 1)",[parent,'Chat del niño '+current.id,JSON.stringify([parent,next])]);conversationId=id(result.insertId);await conn.query('INSERT INTO aa_child_chat_conversations (epoch_id, conversation_id) VALUES (?, ?)',[eid,conversationId]);}
  await conn.query('INSERT INTO aa_chat_assignment_heads (child_id, epoch_id) VALUES (?, ?) ON DUPLICATE KEY UPDATE epoch_id = VALUES(epoch_id)',[current.id,eid]);
  return {changed:true,epochId:eid,conversationId};
 }
 async function accessCurrentConversation(conn,{claims,childId,epochId:requestedEpoch,conversationId}){
  await readCurrentSession(conn,claims,{lock:false});
  // Canonical writer-compatible order: parent user, child, therapist user.
  // Discover without locks; revalidate child before locking therapist or effects.
  const [candidateRows]=await conn.query('SELECT CAST(user_id AS CHAR) AS parent_id, CAST(assigned_therapist_id AS CHAR) AS therapist_id FROM client_profiles WHERE id = ?',[id(childId)]);
  if(candidateRows.length!==1||candidateRows[0].therapist_id===null)fail('CHAT_ASSIGNMENT_REVOKED');
  const candidate=candidateRows[0],parent=id(candidate.parent_id),therapist=id(candidate.therapist_id);
  if(![parent,therapist].includes(id(claims.id)))fail('CHAT_PARTICIPANT_FORBIDDEN');
  const [parents]=await conn.query('SELECT CAST(id AS CHAR) AS id, user_type, status, is_verified FROM users WHERE id = ? FOR UPDATE',[parent]);
  const current=await child(conn,childId);
  if(current.parent_id!==parent||current.therapist_id!==therapist)fail('CHAT_ASSIGNMENT_REVOKED');
  const [therapists]=await conn.query('SELECT CAST(id AS CHAR) AS id, user_type, status, is_verified FROM users WHERE id = ? FOR UPDATE',[therapist]);
  const participants=[...parents,...therapists];
  const who=await actor(conn,claims,['parent','therapist']),active=await head(conn,current.id),eid=epochId(requestedEpoch),cid=id(conversationId);
  if(!active||active.id!==eid||active.archived_at!==null||id(active.child_id)!==current.id||id(active.parent_id)!==current.parent_id||nullableId(active.therapist_id)!==current.therapist_id||current.therapist_id===null)fail('CHAT_ASSIGNMENT_REVOKED');
  if(participants.length!==2||!participants.some(u=>id(u.id)===current.parent_id&&u.user_type==='parent'&&u.status==='active'&&Number(u.is_verified)===1)||!participants.some(u=>id(u.id)===current.therapist_id&&u.user_type==='therapist'&&u.status==='active'&&Number(u.is_verified)===1))fail('CHAT_PARTICIPANT_INACTIVE');
  const expected=who.user_type==='parent'?current.parent_id:current.therapist_id;if(id(who.id)!==expected)fail('CHAT_PARTICIPANT_FORBIDDEN');
  if(await mapped(conn,eid)!==cid)fail('CHAT_CONVERSATION_MISMATCH');
  const [rows]=await conn.query('SELECT is_active FROM conversations WHERE id = ? FOR UPDATE',[cid]);if(rows.length!==1||Number(rows[0].is_active)!==1)fail('CHAT_CONVERSATION_ARCHIVED');
  return {childId:current.id,epochId:eid,conversationId:cid,recipientId:who.user_type==='parent'?current.therapist_id:current.parent_id};
 }
 async function archived(conn,{childId,epochId:requestedEpoch,parentId}){
  const current=await child(conn,childId),eid=epochId(requestedEpoch);if(current.parent_id!==id(parentId))fail('HISTORY_PARENT_REVOKED');
  const [rows]=await conn.query('SELECT id, CAST(child_id AS CHAR) AS child_id, CAST(parent_id AS CHAR) AS parent_id, archived_at FROM aa_chat_assignment_epochs WHERE id = ? FOR UPDATE',[eid]);
  const row=rows[0];if(rows.length!==1||id(row.child_id)!==current.id||id(row.parent_id)!==current.parent_id||row.archived_at===null)fail('HISTORY_NOT_AVAILABLE');
  const conversationId=await mapped(conn,eid);if(!conversationId)fail('HISTORY_NOT_AVAILABLE');return {childId:current.id,epochId:eid,conversationId};
 }
 async function requestHistory(conn,{claims,childId,epochId:requestedEpoch}){
  const who=await actor(conn,claims,['parent']),record=await archived(conn,{childId,epochId:requestedEpoch,parentId:who.id});
  const [existing]=await conn.query("SELECT id FROM aa_chat_history_requests WHERE epoch_id = ? AND parent_id = ? AND status = 'pending' FOR UPDATE",[record.epochId,id(who.id)]);
  if(existing.length)return {requestId:existing[0].id,status:'pending',created:false};
  const requestId=epochId(uuid());await conn.query('INSERT INTO aa_chat_history_requests (id, epoch_id, parent_id) VALUES (?, ?, ?)',[requestId,record.epochId,id(who.id)]);return {requestId,status:'pending',created:true};
 }
 async function historyRequest(conn,requestId){const [rows]=await conn.query('SELECT id, epoch_id, CAST(parent_id AS CHAR) AS parent_id, status FROM aa_chat_history_requests WHERE id = ? FOR UPDATE',[epochId(requestId)]);if(rows.length!==1)fail('HISTORY_REQUEST_NOT_FOUND',404);return rows[0];}
 async function reviewHistory(conn,{claims,childId,requestId,decision,reason,grantHours}){
  const who=await actor(conn,claims,['admin','superadmin']);
  // Lock child before request, matching request/read ordering. Center admin denied.
  const [candidate]=await conn.query('SELECT CAST(user_id AS CHAR) AS parent_id, CAST(assigned_therapist_id AS CHAR) AS therapist_id FROM client_profiles WHERE id = ?',[id(childId)]);if(candidate.length!==1)fail('CHAT_CHILD_NOT_FOUND',404);
  await conn.query('SELECT CAST(id AS CHAR) AS id, user_type, status, is_verified FROM users WHERE id = ? FOR UPDATE',[id(candidate[0].parent_id)]);
  const current=await child(conn,childId);if(current.parent_id!==id(candidate[0].parent_id))fail('HISTORY_PARENT_REVOKED');const request=await historyRequest(conn,requestId);
  await archived(conn,{childId,epochId:request.epoch_id,parentId:request.parent_id});
  if(!['approve','deny','revoke'].includes(decision)||typeof reason!=='string'||!reason.trim()||reason.length>500)fail('HISTORY_INVALID_REVIEW',400);
  if(decision==='revoke'){if(request.status!=='approved')fail('HISTORY_REVIEW_CONFLICT',409);}
  else if(request.status!=='pending')fail('HISTORY_REVIEW_CONFLICT',409);
  if(decision==='approve'&&(!Number.isInteger(grantHours)||grantHours<1||grantHours>24))fail('HISTORY_INVALID_DURATION',400);
  const status={approve:'approved',deny:'denied',revoke:'revoked'}[decision];
  await conn.query('UPDATE aa_chat_history_requests SET status = ?, reviewer_id = ?, reviewed_at = CURRENT_TIMESTAMP(3), decision_reason = ?, grant_until = '+(decision==='approve'?'DATE_ADD(CURRENT_TIMESTAMP(3), INTERVAL ? HOUR)':'NULL')+' WHERE id = ?',[status,id(who.id),reason.trim(),...(decision==='approve'?[grantHours]:[]),request.id]);
  return {requestId:request.id,status};
 }
 async function accessHistory(conn,{claims,childId,requestId}){
  const who=await actor(conn,claims,['parent']);await child(conn,childId);const request=await historyRequest(conn,requestId);
  if(id(request.parent_id)!==id(who.id)||request.status!=='approved')fail('HISTORY_GRANT_REQUIRED');
  const record=await archived(conn,{childId,epochId:request.epoch_id,parentId:who.id});
  const [valid]=await conn.query("SELECT id FROM aa_chat_history_requests WHERE id = ? AND status = 'approved' AND grant_until > CURRENT_TIMESTAMP(3) FOR UPDATE",[request.id]);
  if(valid.length!==1)fail('HISTORY_GRANT_EXPIRED');
  return {...record,readOnly:true}; // Never accepted by the current-chat send path.
 }
 return {readAssignmentEpoch,rotateAssignmentEpoch,accessCurrentConversation,requestHistory,reviewHistory,accessHistory};
}
module.exports={createChildChatCore,id,epochId};
