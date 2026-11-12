'use strict';
// PREPARATION ONLY. No live router, legacy fallback, notification or network sender.
const {createHash}=require('node:crypto');
const {id,epochId}=require('../staged-child-chat/childChatCore.cjs');
const {beginAssignmentTransaction,commitAssignmentTransaction,rollbackAssignmentTransaction,releaseAssignmentConnection,requireAssignmentTransaction,currentAssignmentTransaction}=require('../staged-write/assignmentTransaction.js');
const fail=(code,status=403)=>{throw Object.assign(new Error(code),{code,status});};
const scopeOf=x=>({childId:id(x.childId),epochId:epochId(x.epochId),conversationId:id(x.conversationId)});
const page=n=>{if(n===undefined)return 30;if(!Number.isInteger(n)||n<1||n>100)fail('INVALID_PAGE_SIZE',400);return n;};
const label=v=>typeof v==='string'?v.slice(0,120):'';
function createChildChatApi({pool,core,readCurrentSession,attachmentReader,coordinatedReady=false,scopedCallsReady=false,scopedAttachmentsReady=false,attachmentUploader}={}){
 if(typeof scopedAttachmentsReady!=='boolean'||scopedAttachmentsReady&&typeof attachmentUploader!=='function')throw new TypeError('CHAT_UPLOAD_DEPENDENCIES_REQUIRED');
 if(typeof scopedCallsReady!=='boolean'||typeof coordinatedReady!=='boolean'||!pool||typeof pool.getConnection!=='function'||typeof readCurrentSession!=='function'||!['accessCurrentConversation','accessHistory','requestHistory','reviewHistory'].every(k=>typeof core?.[k]==='function'))throw new TypeError('CHAT_API_DEPENDENCIES_REQUIRED');
 async function transaction(claims,work){
  const conn=await pool.getConnection();let commitStarted=false,committed=false;
  try{const token=await beginAssignmentTransaction(conn);const result=await work(conn);await actor(conn,claims,['parent','therapist','admin','superadmin'],{lock:true});commitStarted=true;await commitAssignmentTransaction(conn,token);committed=true;return result;}
  catch(error){if(commitStarted&&!committed){throw Object.assign(new Error('CHAT_COMMIT_OUTCOME_UNKNOWN'),{code:'CHAT_COMMIT_OUTCOME_UNKNOWN',status:503});}
   try{await rollbackAssignmentTransaction(conn);}catch{}
   if(error.code==='ER_DUP_ENTRY')fail('CHAT_IDEMPOTENCY_CONFLICT',409);throw error;
  }finally{releaseAssignmentConnection(conn);}
 }
 async function actor(conn,claims,roles,{lock=true}={}){
  await readCurrentSession(conn,claims,{lock});
  const [rows]=await conn.query('SELECT CAST(id AS CHAR) AS id, user_type, status, is_verified FROM users WHERE id = ?'+(lock?' FOR UPDATE':''),[id(claims?.id)]);
  const a=rows[0];if(rows.length!==1||id(a.id)!==id(claims.id)||a.status!=='active'||Number(a.is_verified)!==1||!roles.includes(a.user_type))fail('CHAT_ACTOR_FORBIDDEN');return a;
 }
 async function lockDirectory(conn,claims){
  requireAssignmentTransaction(conn,currentAssignmentTransaction(conn));
  const who=await actor(conn,claims,['parent','therapist'],{lock:false}),column=who.user_type==='parent'?'user_id':'assigned_therapist_id';
  const sql=`SELECT CAST(id AS CHAR) AS id, CAST(user_id AS CHAR) AS parent_id, CAST(assigned_therapist_id AS CHAR) AS therapist_id FROM client_profiles WHERE ${column} = ? ORDER BY id LIMIT 1001`;
  const [discovered]=await conn.query(sql,[id(who.id)]);if(discovered.length>1000)fail('CHAT_COHORT_NOT_READY',503);
  const parents=[...new Set(discovered.map(c=>id(c.parent_id)))];if(who.user_type==='parent'&&!parents.includes(id(who.id)))parents.push(id(who.id));parents.sort((a,b)=>BigInt(a)<BigInt(b)?-1:1);
  for(const parent of parents)await conn.query('SELECT CAST(id AS CHAR) AS id, user_type, status, is_verified FROM users WHERE id = ? FOR UPDATE',[parent]);
  // Lock the entire current directory range before therapist actor: detect new/deleted children without lock inversion.
  const [current]=await conn.query(sql+' FOR UPDATE',[id(who.id)]),tuple=rows=>JSON.stringify(rows.map(c=>[String(c.id),String(c.parent_id),c.therapist_id===null?null:String(c.therapist_id)]));
  if(tuple(current)!==tuple(discovered))fail('CHAT_COHORT_CHANGED',409);
  const therapists=[...new Set(current.filter(c=>c.therapist_id!==null).map(c=>id(c.therapist_id)))];if(who.user_type==='therapist'&&!therapists.includes(id(who.id)))therapists.push(id(who.id));therapists.sort((a,b)=>BigInt(a)<BigInt(b)?-1:1);
  for(const therapist of therapists)await conn.query('SELECT CAST(id AS CHAR) AS id, user_type, status, is_verified FROM users WHERE id = ? FOR UPDATE',[therapist]);
  // READ COMMITTED is established by the branded transaction before discovery.
  // A writer may have committed another family while we waited for this mutex.
  const [afterMutex]=await conn.query(sql,[id(who.id)]);
  if(tuple(afterMutex)!==tuple(discovered))fail('CHAT_COHORT_CHANGED',409);
  const locked=await actor(conn,claims,['parent','therapist'],{lock:true});if(locked.user_type!==who.user_type)fail('CHAT_ACTOR_FORBIDDEN');
  return {...locked,directoryIds:Object.freeze(discovered.map(c=>id(c.id)))};
 }
 async function ownedChild(conn,claims,childId){
  await actor(conn,claims,['parent'],{lock:true});
  const [rows]=await conn.query('SELECT CAST(id AS CHAR) AS id FROM client_profiles WHERE id = ? AND user_id = ? FOR UPDATE',[id(childId),id(claims.id)]);
  if(rows.length!==1)fail('CHAT_CHILD_NOT_FOUND',404);
 }
 async function messages(conn,scope,input){
  const limit=page(input.limit),before=input.beforeMessageId===undefined?null:id(input.beforeMessageId);
  const [rows]=await conn.query(`SELECT CAST(m.id AS CHAR) AS id, CAST(m.remitente_id AS CHAR) AS sender_id, m.contenido, m.tipo, m.created_at, p.message_id AS private_attachment FROM messages m LEFT JOIN aa_private_chat_attachments p ON p.message_id=m.id WHERE m.conversation_id=?${before?' AND m.id < ?':''} ORDER BY m.id DESC LIMIT ${limit+1}`,[scope.conversationId,...(before?[before]:[])]);
  const more=rows.length>limit,selected=rows.slice(0,limit);
  return {scope,items:selected.map(r=>({id:id(r.id),senderId:id(r.sender_id),text:typeof r.contenido==='string'?r.contenido:'',type:r.tipo==='texto'?'texto':'attachment',createdAt:r.created_at,attachment:r.private_attachment==null?null:{messageId:id(r.id)}})),nextBeforeMessageId:more?id(selected[selected.length-1].id):null};
 }
 async function mode(input){return transaction(input.claims,async conn=>{
  const who=await lockDirectory(conn,input.claims);
  const [rows]=await conn.query('SELECT id FROM aa_chat_assignment_epochs WHERE parent_id=? OR therapist_id=? LIMIT 1 FOR UPDATE',[id(input.claims.id),id(input.claims.id)]);
  if(!rows.length){
   const join=who.user_type==='parent'?'e.therapist_id=cp.assigned_therapist_id':'e.parent_id=cp.user_id';
   const owned=who.user_type==='parent'?'cp.user_id':'cp.assigned_therapist_id';
   const [neighbors]=await conn.query(`SELECT e.id FROM client_profiles cp JOIN aa_chat_assignment_epochs e ON ${join} WHERE ${owned}=? LIMIT 1 FOR UPDATE`,[id(who.id)]);
   if(neighbors.length)fail('CHAT_COHORT_NOT_READY',503);
   const [mappedChildren]=await conn.query(`SELECT h.child_id FROM client_profiles cp JOIN aa_chat_assignment_heads h ON h.child_id=cp.id WHERE ${owned}=? LIMIT 1 FOR UPDATE`,[id(who.id)]);
   if(mappedChildren.length)fail('CHAT_COHORT_NOT_READY',503);
  }
  if(rows.length){
   if(!coordinatedReady)fail('CHAT_COHORT_NOT_READY',503);
   const column=who.user_type==='parent'?'cp.user_id':'cp.assigned_therapist_id';
   const [children]=await conn.query(`SELECT CAST(cp.id AS CHAR) AS child_id, CAST(cp.user_id AS CHAR) AS parent_id, CAST(cp.assigned_therapist_id AS CHAR) AS therapist_id, e.id AS epoch_id, CAST(e.child_id AS CHAR) AS epoch_child, CAST(e.parent_id AS CHAR) AS epoch_parent, CAST(e.therapist_id AS CHAR) AS epoch_therapist, e.archived_at, CAST(c.conversation_id AS CHAR) AS conversation_id, v.is_active FROM client_profiles cp LEFT JOIN aa_chat_assignment_heads h ON h.child_id=cp.id LEFT JOIN aa_chat_assignment_epochs e ON e.id=h.epoch_id LEFT JOIN aa_child_chat_conversations c ON c.epoch_id=e.id LEFT JOIN conversations v ON v.id=c.conversation_id WHERE ${column}=? ORDER BY cp.id LIMIT 1001 FOR UPDATE`,[id(who.id)]);
   if(children.length>1000)fail('CHAT_COHORT_NOT_READY',503);
   for(const c of children){if(!c.epoch_id||c.archived_at!==null||String(c.epoch_child)!==String(c.child_id)||String(c.epoch_parent)!==String(c.parent_id)||c.epoch_therapist!==c.therapist_id||(c.therapist_id===null?c.conversation_id!==null:(!c.conversation_id||Number(c.is_active)!==1)))fail('CHAT_COHORT_NOT_READY',503);epochId(c.epoch_id);}
  }
  return {mode:rows.length?'child-epoch-v1':'legacy',actorId:id(input.claims.id)};
 });}
 async function listCurrent(input){return transaction(input.claims,async conn=>{
  const a=await lockDirectory(conn,input.claims),limit=page(input.limit),before=input.beforeChildId===undefined?null:id(input.beforeChildId);
  const column=a.user_type==='parent'?'cp.user_id':'cp.assigned_therapist_id';
  const [rows]=await conn.query(`SELECT CAST(cp.id AS CHAR) AS child_id, e.id AS epoch_id, CAST(c.conversation_id AS CHAR) AS conversation_id FROM client_profiles cp JOIN aa_chat_assignment_heads h ON h.child_id=cp.id JOIN aa_chat_assignment_epochs e ON e.id=h.epoch_id JOIN aa_child_chat_conversations c ON c.epoch_id=e.id WHERE ${column}=? AND e.archived_at IS NULL${before?' AND cp.id < ?':''} ORDER BY cp.id DESC LIMIT ${limit+1}`,[id(a.id),...(before?[before]:[])]);
  if(rows.some(r=>!a.directoryIds.includes(id(r.child_id))))fail('CHAT_COHORT_CHANGED',409);
  const items=[];
  for(const r of rows.slice(0,limit)){
   const scope=scopeOf({childId:r.child_id,epochId:r.epoch_id,conversationId:r.conversation_id});
   const access=await core.accessCurrentConversation(conn,{claims:input.claims,...scope});
   const [names]=await conn.query('SELECT cp.nombre_nino AS child_name, u.name AS partner_name FROM client_profiles cp JOIN users u ON u.id=? WHERE cp.id=?',[id(access.recipientId),scope.childId]);
   if(names.length!==1)fail('CHAT_SCOPE_UNAVAILABLE',404);
   items.push({scope,partnerId:id(access.recipientId),childName:label(names[0].child_name),partnerName:label(names[0].partner_name)});
  }
  return {items,nextBeforeChildId:rows.length>limit?items[items.length-1].scope.childId:null,capabilities:{text:true,uploads:scopedAttachmentsReady,attachmentPolicy:{...require('../staged-scoped-attachments/attachmentPolicy.cjs').POLICY,scanning:attachmentUploader?.scannerConfigured?'configured':'not_configured'},calls:scopedCallsReady,polling:true}};
 });}
 async function listMessages(input){return transaction(input.claims,async conn=>{const scope=scopeOf(await core.accessCurrentConversation(conn,input));const result=await messages(conn,scope,input);await core.accessCurrentConversation(conn,input);return result;});}
 async function savedMessage(conn,messageId,scope,senderId,text){const [rows]=await conn.query('SELECT created_at FROM messages WHERE id=? AND conversation_id=? AND remitente_id=? AND tipo=\'texto\' AND contenido=? FOR UPDATE',[messageId,scope.conversationId,senderId,text]);if(rows.length!==1)fail('CHAT_MESSAGE_INTEGRITY_ERROR',409);return {id:messageId,senderId,text,type:'texto',createdAt:rows[0].created_at,attachment:null};}
 async function sendText(input){
  if(typeof input.text!=='string'||!input.text.trim()||input.text.length>10000)fail('CHAT_TEXT_INVALID',400);
  const requestId=epochId(input.clientMessageId),scope=scopeOf(input),senderId=id(input.claims?.id);
  const digest=createHash('sha256').update(JSON.stringify([senderId,scope.childId,scope.epochId,scope.conversationId,input.text])).digest('hex');
  return transaction(input.claims,async conn=>{
   await core.accessCurrentConversation(conn,input);
   const [keys]=await conn.query('SELECT payload_sha256, CAST(message_id AS CHAR) AS message_id FROM aa_child_chat_send_keys WHERE sender_id=? AND request_id=? FOR UPDATE',[senderId,requestId]);
   if(keys.length){if(keys.length!==1||keys[0].payload_sha256!==digest)fail('CHAT_IDEMPOTENCY_CONFLICT',409);const message=await savedMessage(conn,id(keys[0].message_id),scope,senderId,input.text);return {scope,message,duplicate:true};}
   await conn.query('INSERT INTO aa_child_chat_send_keys (sender_id,request_id,payload_sha256) VALUES (?,?,?)',[senderId,requestId,digest]);
   const [insert]=await conn.query("INSERT INTO messages (conversation_id,remitente_id,contenido,tipo,attachment_url,leido) VALUES (?,?,?,'texto',NULL,0)",[scope.conversationId,senderId,input.text]);
   const messageId=id(insert.insertId);
   await conn.query('UPDATE aa_child_chat_send_keys SET message_id=? WHERE sender_id=? AND request_id=?',[messageId,senderId,requestId]);
   await core.accessCurrentConversation(conn,input);
   return {scope,message:await savedMessage(conn,messageId,scope,senderId,input.text),duplicate:false};
  });
 }
 async function listHistoryChildren(input){return transaction(input.claims,async conn=>{await actor(conn,input.claims,['parent']);const limit=page(input.limit),before=input.beforeChildId===undefined?null:id(input.beforeChildId);const [rows]=await conn.query(`SELECT CAST(id AS CHAR) AS child_id,nombre_nino AS child_name FROM client_profiles WHERE user_id=?${before?' AND id < ?':''} ORDER BY id DESC LIMIT ${limit+1} FOR UPDATE`,[id(input.claims.id),...(before?[before]:[])]);const items=rows.slice(0,limit).map(r=>({childId:id(r.child_id),childName:label(r.child_name)}));return {items,nextBeforeChildId:rows.length>limit?items[items.length-1].childId:null};});}
 async function listHistory(input){return transaction(input.claims,async conn=>{
  await ownedChild(conn,input.claims,input.childId);const limit=page(input.limit),before=input.beforeEpochId===undefined?null:epochId(input.beforeEpochId);
  const [rows]=await conn.query(`SELECT e.id AS epoch_id, CAST(c.conversation_id AS CHAR) AS conversation_id, e.archived_at FROM aa_chat_assignment_epochs e JOIN aa_child_chat_conversations c ON c.epoch_id=e.id WHERE e.child_id=? AND e.parent_id=? AND e.archived_at IS NOT NULL${before?' AND e.id < ?':''} ORDER BY e.id DESC LIMIT ${limit+1}`,[id(input.childId),id(input.claims.id),...(before?[before]:[])]);
  const items=[];
  for(const r of rows.slice(0,limit)){
   const [requests]=await conn.query('SELECT id,status,grant_until, (status=\'approved\' AND grant_until>CURRENT_TIMESTAMP(3)) AS can_read FROM aa_chat_history_requests WHERE epoch_id=? AND parent_id=? ORDER BY created_at DESC,id DESC LIMIT 1',[epochId(r.epoch_id),id(input.claims.id)]);
   const req=requests[0];items.push({scope:scopeOf({childId:input.childId,epochId:r.epoch_id,conversationId:r.conversation_id}),archivedAt:r.archived_at,request:req?{requestId:epochId(req.id),status:req.status,grantUntil:req.grant_until,canRead:Number(req.can_read)===1}:null});
  }
  return {childId:id(input.childId),items,nextBeforeEpochId:rows.length>limit?items[items.length-1].scope.epochId:null};
 });}
 async function requestHistory(input){return transaction(input.claims,async conn=>{const result=await core.requestHistory(conn,input);return {childId:id(input.childId),epochId:epochId(input.epochId),...result};});}
 async function readHistory(input){return transaction(input.claims,async conn=>{const scope=scopeOf(await core.accessHistory(conn,input));const result=await messages(conn,scope,input);await core.accessHistory(conn,input);return {...result,readOnly:true};});}
 async function listHistoryRequests(input){return transaction(input.claims,async conn=>{
  await actor(conn,input.claims,['admin','superadmin']);const status=input.status??'pending';if(!['pending','approved'].includes(status))fail('HISTORY_QUEUE_STATUS_INVALID',400);const limit=page(input.limit),before=input.beforeRequestId===undefined?null:epochId(input.beforeRequestId);
  const [rows]=await conn.query(`SELECT r.id AS request_id, CAST(cp.id AS CHAR) AS child_id, cp.nombre_nino AS child_name, CAST(r.parent_id AS CHAR) AS parent_id, r.status, r.created_at, r.grant_until FROM aa_chat_history_requests r JOIN aa_chat_assignment_epochs e ON e.id=r.epoch_id AND e.parent_id=r.parent_id AND e.archived_at IS NOT NULL JOIN client_profiles cp ON cp.id=e.child_id AND cp.user_id=r.parent_id WHERE r.status=?${before?' AND r.id < ?':''} ORDER BY r.id DESC LIMIT ${limit+1} FOR UPDATE`,[status,...(before?[before]:[])]);
  const selected=rows.slice(0,limit);return {items:selected.map(r=>({requestId:epochId(r.request_id),childId:id(r.child_id),childName:label(r.child_name),parentId:id(r.parent_id),status:r.status,createdAt:r.created_at,grantUntil:r.grant_until??null})),nextBeforeRequestId:rows.length>limit?epochId(selected[selected.length-1].request_id):null};
 });}
 async function reviewHistory(input){return transaction(input.claims,conn=>core.reviewHistory(conn,input));}
 async function authorizeUpload(input){if(!scopedAttachmentsReady)fail('CHAT_ATTACHMENTS_DISABLED',423);return transaction(input.claims,async conn=>{await actor(conn,input.claims,['parent','therapist']);return {authorized:true};});}
 async function uploadAttachment(input){if(!scopedAttachmentsReady)fail('CHAT_ATTACHMENTS_DISABLED',423);return attachmentUploader(input,{transaction,core});}
 async function downloadAttachment(input){if(typeof attachmentReader!=='function')fail('CHAT_ATTACHMENTS_DISABLED',423);return transaction(input.claims,conn=>attachmentReader(conn,input));}
 const gated=fn=>async input=>{if(coordinatedReady!==true)fail('CHAT_COHORT_NOT_READY',503);return fn(input);};
 return Object.freeze({mode,...Object.fromEntries(Object.entries({listCurrent,listMessages,sendText,listHistoryChildren,listHistory,requestHistory,readHistory,listHistoryRequests,reviewHistory,authorizeUpload,uploadAttachment,downloadAttachment}).map(([name,fn])=>[name,gated(fn)]))});
}
module.exports={createChildChatApi};
