'use strict';
const {redactLegacyText}=require('./redactLegacyText.cjs');
// PREPARATION ONLY. Does not mount routes, contact services or mutate legacy bytes.
const {randomUUID}=require('node:crypto');
const {id,epochId}=require('../staged-child-chat/childChatCore.cjs');
const fail=(code,status=403)=>{throw Object.assign(new Error(code),{code,status});};
const LABEL='Historial anterior al cambio · sin atribución a un niño';
// Nullable legacy tinyint values are unknown, not evidence of archival.
const explicitlyInactive=value=>value===0||value==='0';
function isoTimestamp(value){
 const validNumber=typeof value==='number'&&Number.isSafeInteger(value)&&value>=0;
 const validString=typeof value==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value);
 if(!(value instanceof Date)&&!validNumber&&!validString)fail('LEGACY_TIMESTAMP_INVALID',503);
 const date=new Date(value);if(!Number.isFinite(date.getTime()))fail('LEGACY_TIMESTAMP_INVALID',503);
 const iso=date.toISOString();if(validString&&iso!==value)fail('LEGACY_TIMESTAMP_INVALID',503);return iso;
}
const page=(input,key)=>{const limit=input.limit===undefined?25:input.limit;if(!Number.isInteger(limit)||limit<1||limit>50)fail('LEGACY_PAGE_INVALID',400);return {limit,before:input[key]===undefined?null:(key==='beforeRequestId'?epochId(input[key]):id(input[key]))};};
function createLegacyHistory({pool,coordinatedReady=false,now=()=>Date.now(),uuid=randomUUID}={}){
 if(typeof pool?.getConnection!=='function')throw new TypeError('LEGACY_POOL_REQUIRED');
 function access(c){
  if(!c||typeof c!=='object'||Array.isArray(c)||!Number.isFinite(c.exp)||c.exp*1000<=now()||c.nbf!==undefined&&(!Number.isFinite(c.nbf)||c.nbf*1000>now()))fail('LEGACY_SESSION_INVALID',401);
  const actor=id(c.id);for(const k of ['sub','userId'])if(Object.hasOwn(c,k)&&id(c[k])!==actor)fail('LEGACY_SESSION_INVALID',401);
  for(const k of ['purpose','token_use','token_type'])if(Object.hasOwn(c,k)&&c[k]!=='access')fail('LEGACY_SESSION_INVALID',401);
  const sv=Object.hasOwn(c,'sv')?c.sv:0;if(!Number.isSafeInteger(sv)||sv<0)fail('LEGACY_SESSION_INVALID',401);return {actor,sv};
 }
 async function actor(conn,claims,roles){
  const {actor:aid,sv}=access(claims);
  const [rows]=await conn.query('SELECT CAST(id AS CHAR) AS id,user_type,status,is_verified,CAST(metadata AS CHAR) AS metadata FROM users WHERE id = ? FOR UPDATE',[aid]);
  const u=rows[0];if(rows.length!==1||id(u.id)!==aid||u.status!=='active'||Number(u.is_verified)!==1||!roles.includes(u.user_type))fail('LEGACY_ACTOR_FORBIDDEN');
  let m=u.metadata;if(m==null)m={};else if(typeof m==='string'){try{m=JSON.parse(m);}catch{fail('LEGACY_SESSION_INVALID',401);}}
  if(!m||typeof m!=='object'||Array.isArray(m))fail('LEGACY_SESSION_INVALID',401);
  const current=Object.hasOwn(m,'auth_session_version')?m.auth_session_version:0;if(!Number.isSafeInteger(current)||current<0||current!==sv)fail('LEGACY_SESSION_INVALID',401);
  access(claims);return u;
 }
 async function persisted(conn,cid,parentId,{requireInactive=false}={}){
  const [rows]=await conn.query('SELECT participants,is_active FROM conversations WHERE id = ? FOR UPDATE',[id(cid)]);
  if(rows.length!==1||requireInactive&&!explicitlyInactive(rows[0].is_active))fail('LEGACY_SOURCE_NOT_FROZEN',409);
  let p=rows[0].participants;if(typeof p==='string'){try{p=JSON.parse(p);}catch{fail('LEGACY_PARTICIPANTS_INVALID');}}
  if(!Array.isArray(p)||p.length!==2)fail('LEGACY_PARTICIPANTS_INVALID');p=p.map(id);
  if(p[0]===p[1]||!p.includes(id(parentId)))fail('LEGACY_PARTICIPANTS_INVALID');
  const therapist=p.find(v=>v!==id(parentId));
  const [users]=await conn.query('SELECT CAST(id AS CHAR) AS id,user_type,status,is_verified FROM users WHERE id IN (?, ?) ORDER BY id FOR UPDATE',[id(parentId),therapist]);
  if(users.length!==2||!users.some(u=>id(u.id)===id(parentId)&&u.user_type==='parent'&&u.status==='active'&&Number(u.is_verified)===1)||!users.some(u=>id(u.id)===therapist&&u.user_type==='therapist'&&u.status==='active'&&Number(u.is_verified)===1))fail('LEGACY_PARTICIPANTS_INVALID');
  const [mapped]=await conn.query('SELECT conversation_id FROM aa_child_chat_conversations WHERE conversation_id = ? FOR UPDATE',[id(cid)]);if(mapped.length)fail('LEGACY_SOURCE_UNAVAILABLE');
  return {conversation_id:id(cid),parent_id:id(parentId),therapist_id:therapist,is_active:explicitlyInactive(rows[0].is_active)?0:1};
 }
 async function source(conn,cid,parentId,{pending=false,approval=false}={}){
  const [sources]=await conn.query('SELECT CAST(conversation_id AS CHAR) AS conversation_id,CAST(parent_id AS CHAR) AS parent_id,CAST(therapist_id AS CHAR) AS therapist_id,CAST(max_message_id AS CHAR) AS max_message_id,archived_at FROM aa_legacy_history_sources WHERE conversation_id = ? AND disabled_at IS NULL FOR UPDATE',[id(cid)]);
  const s=sources[0];if(sources.length!==1||id(s.parent_id)!==id(parentId)||!pending&&!approval&&!s.archived_at)fail('LEGACY_SOURCE_UNAVAILABLE');id(s.max_message_id);
  const p=await persisted(conn,cid,parentId,{requireInactive:!pending});if(p.therapist_id!==id(s.therapist_id))fail('LEGACY_PARTICIPANTS_INVALID');return s;
 }
 async function enroll(conn,cid,parentId){
  const p=await persisted(conn,cid,parentId);
  const [existing]=await conn.query('SELECT conversation_id FROM aa_legacy_history_sources WHERE conversation_id = ? FOR UPDATE',[id(cid)]);
  if(existing.length)return source(conn,cid,parentId,{pending:true});
  const [max]=await conn.query('SELECT CAST(MAX(id) AS CHAR) AS max_message_id FROM messages WHERE conversation_id = ?',[id(cid)]);
  if(max.length!==1||max[0].max_message_id===null)fail('LEGACY_EMPTY_CONVERSATION',409);
  const ceiling=id(max[0].max_message_id);
  await conn.query('INSERT INTO aa_legacy_history_sources (conversation_id,parent_id,therapist_id,max_message_id,provenance) VALUES (?, ?, ?, ?, ?)',[id(cid),id(parentId),p.therapist_id,ceiling,'persisted-participants-current-roles']);
  return source(conn,cid,parentId,{pending:true});
 }
 async function requestRow(conn,rid,{lock=true}={}){const [rows]=await conn.query('SELECT id,CAST(conversation_id AS CHAR) AS conversation_id,CAST(parent_id AS CHAR) AS parent_id,status,created_at,grant_until,(grant_until > CURRENT_TIMESTAMP(3)) AS unexpired FROM aa_legacy_history_requests WHERE id = ?'+(lock?' FOR UPDATE':''),[epochId(rid)]);if(rows.length!==1)fail('LEGACY_REQUEST_UNAVAILABLE',404);return rows[0];}
 async function lockParents(conn,rows){
  // All affected parents precede request/source/conversation and therapist locks.
  // Admin pages freeze discovered IDs; never acquire an undiscovered parent late.
  const parents=[...new Set(rows.map(r=>id(r.parent_id)))].sort((a,b)=>BigInt(a)<BigInt(b)?-1:1);
  for(const parent of parents){const [users]=await conn.query('SELECT CAST(id AS CHAR) AS id,user_type,status,is_verified FROM users WHERE id = ? FOR UPDATE',[parent]);
   if(users.length!==1||id(users[0].id)!==parent||users[0].user_type!=='parent'||users[0].status!=='active'||Number(users[0].is_verified)!==1)fail('LEGACY_PARTICIPANTS_INVALID');}
 }
 function sameDiscovery(before,after){if(id(before.parent_id)!==id(after.parent_id)||id(before.conversation_id)!==id(after.conversation_id)||before.status!==after.status)fail('LEGACY_REQUEST_CHANGED',409);}
 const summary=r=>({requestId:r.id,conversationId:String(r.conversation_id),parentId:String(r.parent_id),status:r.status,createdAt:isoTimestamp(r.created_at),grantUntil:r.grant_until==null?null:isoTimestamp(r.grant_until),label:LABEL});
 async function audit(conn,who,event,{requestId=null,conversationId=null,reason=null}={}){await conn.query('INSERT INTO aa_legacy_history_audit (actor_id,event_type,request_id,conversation_id,reason) VALUES (?, ?, ?, ?, ?)',[id(who.id),event,requestId,conversationId,reason]);}
 async function tx(claims,roles,work){
  if(coordinatedReady!==true)fail('LEGACY_HISTORY_NOT_READY',503);
  const conn=await pool.getConnection();let committing=false,destroyed=false;
  try{await conn.beginTransaction();const who=await actor(conn,claims,roles);const result=await work(conn,who);await actor(conn,claims,roles);committing=true;await conn.commit();return result;}
  catch(e){if(committing){destroyed=true;conn.destroy();fail('LEGACY_COMMIT_OUTCOME_UNKNOWN',503);}try{await conn.rollback();}catch{destroyed=true;conn.destroy();}throw e;}finally{if(!destroyed)conn.release();}
 }
 async function listConversations(input){return tx(input.claims,['parent'],async(conn,who)=>{
  const {limit,before}=page(input,'beforeConversationId');
  const [rows]=await conn.query('SELECT CAST(c.id AS CHAR) AS conversation_id FROM conversations c WHERE (JSON_CONTAINS(c.participants,JSON_QUOTE(?)) OR JSON_CONTAINS(c.participants,CAST(? AS JSON))) AND JSON_LENGTH(c.participants) = 2 AND NOT EXISTS (SELECT 1 FROM aa_child_chat_conversations m WHERE m.conversation_id=c.id)'+(before?' AND c.id < ?':'')+' ORDER BY c.id DESC LIMIT '+(limit+1)+' FOR UPDATE',[id(who.id),id(who.id),...(before?[before]:[])]);
  const items=[];for(const row of rows.slice(0,limit)){const p=await persisted(conn,row.conversation_id,who.id);items.push({conversationId:p.conversation_id,originalTherapistId:p.therapist_id,label:LABEL,approvalRequiresArchive:p.is_active!==0});}
  for(const item of items)await persisted(conn,item.conversationId,who.id);
  return {items,nextBeforeConversationId:rows.length>limit?items.at(-1).conversationId:null};
 });}
 async function request(input){return tx(input.claims,['parent'],async(conn,who)=>{
  const s=await enroll(conn,id(input.conversationId),who.id);
  const [pending]=await conn.query("SELECT id,status FROM aa_legacy_history_requests WHERE conversation_id = ? AND parent_id = ? AND (status = 'pending' OR (status = 'approved' AND grant_until > CURRENT_TIMESTAMP(3))) ORDER BY created_at DESC,id DESC LIMIT 1 FOR UPDATE",[id(s.conversation_id),id(who.id)]);
  if(pending.length){await source(conn,s.conversation_id,who.id,{pending:true});return {requestId:pending[0].id,status:pending[0].status,created:false};}
  const rid=epochId(uuid());await conn.query("INSERT INTO aa_legacy_history_requests (id,conversation_id,parent_id,status) VALUES (?, ?, ?, 'pending')",[rid,id(s.conversation_id),id(who.id)]);
  await audit(conn,who,'requested',{requestId:rid,conversationId:id(s.conversation_id)});await source(conn,s.conversation_id,who.id,{pending:true});return {requestId:rid,status:'pending',created:true};
 });}
 async function list(input,admin=false){return tx(input.claims,admin?['admin','superadmin']:['parent'],async(conn,who)=>{
  const {limit,before}=page(input,'beforeRequestId');const status=input.status===undefined?(admin?'pending':null):input.status;if(status!==null&&!['pending','approved','denied','revoked'].includes(status))fail('LEGACY_STATUS_INVALID',400);
  const filters=[],args=[];if(!admin){filters.push('parent_id = ?');args.push(id(who.id));}if(status){filters.push('status = ?');args.push(status);}if(before){filters.push('id < ?');args.push(before);}
  const [rows]=await conn.query('SELECT id,CAST(conversation_id AS CHAR) AS conversation_id,CAST(parent_id AS CHAR) AS parent_id,status,created_at,grant_until FROM aa_legacy_history_requests'+(filters.length?' WHERE '+filters.join(' AND '):'')+' ORDER BY id DESC LIMIT '+(limit+1),args);
  const selected=rows.slice(0,limit);if(admin)await lockParents(conn,selected);
  const current=[];for(const candidate of selected){const r=await requestRow(conn,candidate.id);sameDiscovery(candidate,r);if(!admin&&id(r.parent_id)!==id(who.id))fail('LEGACY_GRANT_REQUIRED');current.push(r);}
  const items=[];for(const r of current){await source(conn,r.conversation_id,r.parent_id,{pending:true});items.push(summary(r));}for(const r of items)await source(conn,r.conversationId,r.parentId,{pending:true});
  return {items,nextBeforeRequestId:rows.length>limit?items.at(-1).requestId:null};
 });}
 async function review(input){return tx(input.claims,['admin','superadmin'],async(conn,who)=>{
  const {decision,reason,grantHours}=input;if(!['approve','deny','revoke'].includes(decision)||typeof reason!=='string'||!reason.trim()||reason.length>500||input.participantsVerified!==true)fail('LEGACY_REVIEW_INVALID',400);
  if(decision==='approve'&&(!Number.isInteger(grantHours)||grantHours<1||grantHours>24))fail('LEGACY_DURATION_INVALID',400);
  const candidate=await requestRow(conn,input.requestId,{lock:false});if(id(candidate.parent_id)===id(who.id))fail('LEGACY_SELF_REVIEW_FORBIDDEN');
  await lockParents(conn,[candidate]);const r=await requestRow(conn,input.requestId);sameDiscovery(candidate,r);
  await source(conn,r.conversation_id,r.parent_id,{pending:decision!=='approve',approval:decision==='approve'});
  if(decision==='revoke'?r.status!=='approved':r.status!=='pending')fail('LEGACY_REVIEW_CONFLICT',409);
  const status={approve:'approved',deny:'denied',revoke:'revoked'}[decision];
  if(decision==='approve')await conn.query('UPDATE aa_legacy_history_sources SET archived_at = COALESCE(archived_at,CURRENT_TIMESTAMP(3)),verified_by = ?,verified_at = CURRENT_TIMESTAMP(3) WHERE conversation_id = ?',[id(who.id),id(r.conversation_id)]);
  await conn.query('UPDATE aa_legacy_history_requests SET status = ?,reviewer_id = ?,reviewed_at = CURRENT_TIMESTAMP(3),decision_reason = ?,participants_verified = 1,grant_until = '+(decision==='approve'?'DATE_ADD(CURRENT_TIMESTAMP(3), INTERVAL ? HOUR)':'NULL')+' WHERE id = ?',[status,id(who.id),reason.trim(),...(decision==='approve'?[grantHours]:[]),r.id]);
  await audit(conn,who,decision,{requestId:r.id,conversationId:id(r.conversation_id),reason:reason.trim()});await source(conn,r.conversation_id,r.parent_id,{pending:decision!=='approve'});return {requestId:r.id,status};
 });}
 async function grant(conn,who,rid){const r=await requestRow(conn,rid);if(id(r.parent_id)!==id(who.id)||r.status!=='approved'||Number(r.unexpired)!==1)fail('LEGACY_GRANT_REQUIRED');const s=await source(conn,r.conversation_id,who.id);return {r,s};}
 async function messages(input){return tx(input.claims,['parent'],async(conn,who)=>{
  const {limit,before}=page(input,'beforeMessageId');const {r,s}=await grant(conn,who,input.requestId);
  const [rows]=await conn.query("SELECT CAST(id AS CHAR) AS id,CAST(remitente_id AS CHAR) AS sender_id,CASE WHEN tipo = 'texto' AND attachment_url IS NULL THEN LEFT(contenido,10000) ELSE NULL END AS safe_text,(tipo <> 'texto' OR attachment_url IS NOT NULL) AS attachment_unavailable,created_at FROM messages WHERE conversation_id = ? AND id <= ?"+(before?' AND id < ?':'')+' ORDER BY id DESC LIMIT '+(limit+1)+' FOR UPDATE',[id(s.conversation_id),id(s.max_message_id),...(before?[before]:[])]);
  const items=rows.slice(0,limit).map(m=>{if(![id(s.parent_id),id(s.therapist_id)].includes(id(m.sender_id)))fail('LEGACY_MESSAGE_PARTICIPANT_INVALID');return {id:id(m.id),senderId:id(m.sender_id),text:redactLegacyText(m.safe_text??null),attachmentUnavailable:Number(m.attachment_unavailable)===1,createdAt:isoTimestamp(m.created_at)};});
  await grant(conn,who,r.id);await audit(conn,who,'read',{requestId:r.id,conversationId:id(s.conversation_id)});await grant(conn,who,r.id);
  return {requestId:r.id,conversationId:id(s.conversation_id),label:LABEL,readOnly:true,items,nextBeforeMessageId:rows.length>limit?items.at(-1).id:null};
 });}
 return {listConversations,request,listRequests:i=>list(i),listReviews:i=>list(i,true),review,messages};
}
module.exports={createLegacyHistory,LABEL};
