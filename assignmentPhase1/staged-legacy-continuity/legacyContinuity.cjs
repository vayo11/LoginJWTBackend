'use strict';
// Isolated read-only original-pair reader. No writes except audit records.
const {epochId}=require('../staged-child-chat/childChatCore.cjs');
const {redactLegacyText}=require('../staged-legacy-history/redactLegacyText.cjs');
const {assertMatchingHistoryRequest,messageMetadata,ANCHOR_SELECT,conversationsForUser,validateParentMetadata,provenance,id,active,timestamp,fail}=require('./metadata.cjs');
const LABEL='Conversación anterior entre padre y terapeuta · sin atribución a un niño';
const currentScope=x=>({childId:id(x.childId),epochId:epochId(x.epochId),conversationId:id(x.conversationId)});
function createLegacyContinuity({pool,core,readCurrentSession,coordinatedReady=false,legacyMediaStore}={}){
 if(legacyMediaStore!==undefined&&(typeof legacyMediaStore?.read!=='function'||typeof legacyMediaStore?.canRead!=='function'))throw Error('CONTINUITY_MEDIA_ADAPTER_REQUIRED');
 if(typeof pool?.getConnection!=='function'||typeof core?.accessCurrentConversation!=='function'||typeof readCurrentSession!=='function')throw Error('CONTINUITY_DEPENDENCIES_REQUIRED');
 async function actor(conn,claims){await readCurrentSession(conn,claims,{lock:true});const [rows]=await conn.query('SELECT CAST(id AS CHAR) AS id,user_type,status,is_verified FROM users WHERE id=? FOR UPDATE',[id(claims.id)]);const u=rows[0];if(rows.length!==1||id(u.id)!==id(claims.id)||!['parent','therapist'].includes(u.user_type)||u.status!=='active'||!active(u.is_verified))fail('CONTINUITY_ACTOR_FORBIDDEN',403);return u;}
 async function anchor(conn,input){
  // Core enforces current session and parent → child → therapist lock prefix.
  const scope=currentScope(input);await core.accessCurrentConversation(conn,{...scope,claims:input.claims});await actor(conn,input.claims);
  const [rows]=await conn.query(ANCHOR_SELECT+' WHERE anchor_child_id=? ORDER BY aa_legacy_chat_continuity_sources.conversation_id LIMIT 1001 FOR UPDATE',[scope.childId]);if(rows.length>1000)fail('CONTINUITY_BOUND_EXCEEDED');
  const none={scope,source:null,sources:[],selectionRequired:false};if(rows.length===0)return none;
  if(rows.every(a=>a.anchor_epoch_id!==scope.epochId))return none; // Rotation, including A→B→A, never regrants any original source.
  if(rows.some(a=>a.anchor_epoch_id!==scope.epochId))fail();
  const first=rows[0];const [epochs]=await conn.query('SELECT id,CAST(child_id AS CHAR) AS child_id,CAST(parent_id AS CHAR) AS parent_id,CAST(therapist_id AS CHAR) AS therapist_id,archived_at FROM aa_chat_assignment_epochs WHERE id=? FOR UPDATE',[scope.epochId]);const e=epochs[0];
  if(epochs.length!==1||e.id!==scope.epochId||e.archived_at!==null)fail('CONTINUITY_FORBIDDEN',403);
  for(const a of rows)if(id(e.child_id)!==id(a.anchor_child_id)||id(e.parent_id)!==id(a.parent_id)||id(e.therapist_id)!==id(a.therapist_id)||![id(a.parent_id),id(a.therapist_id)].includes(id(input.claims.id)))fail('CONTINUITY_FORBIDDEN',403);
  const [participants]=await conn.query('SELECT CAST(id AS CHAR) AS id,user_type,status,is_verified FROM users WHERE id IN (?,?) ORDER BY id',[id(first.parent_id),id(first.therapist_id)]);if(participants.length!==2||!participants.some(u=>u.id===first.parent_id&&u.user_type==='parent'&&u.status==='active'&&active(u.is_verified))||!participants.some(u=>u.id===first.therapist_id&&u.user_type==='therapist'&&u.status==='active'&&active(u.is_verified)))fail('CONTINUITY_PARTICIPANT_FORBIDDEN',403);
  const [children]=await conn.query('SELECT CAST(id AS CHAR) AS child_id,CAST(assigned_therapist_id AS CHAR) AS therapist_id FROM client_profiles WHERE user_id=? ORDER BY id',[id(first.parent_id)]);if(children.length!==1||id(children[0].child_id)!==scope.childId||children[0].therapist_id===null||id(children[0].therapist_id)!==id(first.therapist_id))fail();
  await validateParentMetadata(conn,id(first.parent_id),id(first.therapist_id));
  const candidates=await conversationsForUser(conn,id(first.parent_id));if(candidates.length!==rows.length||candidates.some((c,i)=>id(c.conversation_id)!==id(rows[i].conversation_id)))fail();
  for(const a of rows){const original=candidates.find(c=>id(c.conversation_id)===id(a.conversation_id));if(!original||provenance(original,a.parent_id,a.therapist_id)!==a.provenance_sha256)fail();await assertMatchingHistoryRequest(conn,a);if(a.max_message_id!==null)id(a.max_message_id);if(await messageMetadata(conn,id(a.conversation_id),id(a.parent_id),id(a.therapist_id))!==a.max_message_id)fail('CONTINUITY_MESSAGE_METADATA_CHANGED');}
  const requested=input.legacyConversationId===undefined?null:id(input.legacyConversationId),a=requested===null?(rows.length===1?rows[0]:null):rows.find(r=>id(r.conversation_id)===requested);if(requested!==null&&!a)fail('CONTINUITY_FORBIDDEN',403);
  return {scope,source:a,sources:rows.map(r=>({legacyConversationId:id(r.conversation_id),label:LABEL,readOnly:true})),selectionRequired:rows.length>1&&a===null};
 }
 async function tx(input,work){if(coordinatedReady!==true)fail('CONTINUITY_NOT_READY');const conn=await pool.getConnection();let begun=false,committing=false,discard=false;try{await conn.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED');await conn.beginTransaction();begun=true;const access=await anchor(conn,input),result=await work(conn,access);const finalAccess=await anchor(conn,input);if(JSON.stringify(finalAccess)!==JSON.stringify(access))fail('CONTINUITY_ACCESS_CHANGED',403);await actor(conn,input.claims);committing=true;await conn.commit();return result;}catch(e){if(!begun){discard=true;throw e;}if(committing){discard=true;fail('CONTINUITY_COMMIT_OUTCOME_UNKNOWN');}try{await conn.rollback();}catch{discard=true;}throw e;}finally{if(discard)conn.destroy();else conn.release();}}
 async function audit(conn,input,a){await conn.query("INSERT INTO aa_legacy_chat_continuity_audit (actor_id,conversation_id,anchor_epoch_id,event_type) VALUES (?,?,?,'read')",[id(input.claims.id),id(a.conversation_id),epochId(a.anchor_epoch_id)]);}
 async function messages(input){
  const limit=input.limit===undefined?25:input.limit,before=input.beforeMessageId===undefined?null:id(input.beforeMessageId);if(!Number.isInteger(limit)||limit<1||limit>50)fail('CONTINUITY_PAGE_INVALID',400);
  return tx(input,async(conn,{scope,source:a,sources,selectionRequired})=>{
   const response={currentScope:scope,available:sources.length>0,sources,selectionRequired,legacyConversationId:a?id(a.conversation_id):null,label:LABEL,childAttribution:null,readOnly:true,mediaAvailable:!!legacyMediaStore,items:[],nextBeforeMessageId:null};if(!a)return response;
   if(a.max_message_id!==null){
    const [rows]=await conn.query("SELECT CAST(id AS CHAR) AS id,CAST(remitente_id AS CHAR) AS sender_id,CASE WHEN tipo='texto' AND attachment_url IS NULL THEN LEFT(contenido,10000) ELSE NULL END AS safe_text,(tipo<>'texto' OR attachment_url IS NOT NULL) AS attachment_unavailable,(attachment_url IS NOT NULL) AS attachment_present,created_at FROM messages WHERE conversation_id=? AND id<=?"+(before?' AND id<?':'')+' ORDER BY id DESC LIMIT '+(limit+1)+' FOR UPDATE',[id(a.conversation_id),id(a.max_message_id),...(before?[before]:[])]);
    response.items=rows.slice(0,limit).map(m=>{if(![id(a.parent_id),id(a.therapist_id)].includes(id(m.sender_id)))fail('CONTINUITY_MESSAGE_INVALID');if(m.safe_text!==null&&typeof m.safe_text!=='string')fail('CONTINUITY_MESSAGE_INVALID');return {id:id(m.id),senderId:id(m.sender_id),text:redactLegacyText(m.safe_text),attachmentUnavailable:(m.attachment_unavailable===1||m.attachment_unavailable==='1')&&!(legacyMediaStore&&[1,'1'].includes(m.attachment_present)),attachment:legacyMediaStore&&[1,'1'].includes(m.attachment_present)?{messageId:id(m.id)}:null,createdAt:timestamp(m.created_at)};});
    response.nextBeforeMessageId=rows.length>limit?response.items.at(-1).id:null;
   }
   await audit(conn,input,a);return response;
  });
 }
 async function pointer(conn,input,a){
  if(!a||a.max_message_id===null)fail('CONTINUITY_ATTACHMENT_UNAVAILABLE',404);
  const [rows]=await conn.query('SELECT CAST(id AS CHAR) AS id,CAST(remitente_id AS CHAR) AS sender_id,attachment_url FROM messages WHERE id=? AND conversation_id=? AND id<=? FOR UPDATE',[id(input.messageId),id(a.conversation_id),id(a.max_message_id)]);const m=rows[0];if(rows.length!==1||![id(a.parent_id),id(a.therapist_id)].includes(id(m.sender_id))||!legacyMediaStore.canRead(m.attachment_url))fail('CONTINUITY_ATTACHMENT_UNAVAILABLE',404);return {messageId:id(m.id),senderId:id(m.sender_id),url:m.attachment_url,anchorEpoch:a.anchor_epoch_id,legacyConversationId:id(a.conversation_id)};
 }
 async function downloadAttachment(input){
  if(!legacyMediaStore)fail('CONTINUITY_ATTACHMENT_UNAVAILABLE',404);id(input.messageId);
  const original=await tx(input,(conn,{source})=>pointer(conn,input,source));
  // No DB locks held during public-only bounded SDK IO. Never expose this URL.
  const bytes=await legacyMediaStore.read(original.url);if(!Buffer.isBuffer(bytes)||!bytes.length||bytes.length>10*1024*1024)fail('CONTINUITY_ATTACHMENT_UNAVAILABLE',404);
  return tx(input,async(conn,{source})=>{const current=await pointer(conn,input,source);if(JSON.stringify(current)!==JSON.stringify(original))fail('CONTINUITY_ATTACHMENT_UNAVAILABLE',404);await audit(conn,input,source);return {bytes,headers:{'Content-Type':'application/octet-stream','Content-Disposition':'attachment; filename="archivo-anterior.bin"','Content-Length':String(bytes.length),'Cache-Control':'private, no-store, max-age=0','Pragma':'no-cache','X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'none'; sandbox"}};});
 }
 return {messages,downloadAttachment};
}
module.exports={createLegacyContinuity,LABEL,currentScope};
