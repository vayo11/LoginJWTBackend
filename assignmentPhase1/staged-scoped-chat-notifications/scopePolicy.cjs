'use strict';
const {id,epochId}=require('../staged-child-chat/childChatCore.cjs');
const fail=()=>{throw Object.assign(Error('SCOPED_CHAT_NOTICE_STALE'),{code:'SCOPED_CHAT_NOTICE_STALE',status:403});};
function sessionVersion(meta){if(meta==null)meta={};else if(typeof meta==='string'){try{meta=JSON.parse(meta);}catch{fail();}}if(!meta||typeof meta!=='object'||Array.isArray(meta))fail();const v=Object.hasOwn(meta,'auth_session_version')?meta.auth_session_version:0;if(!Number.isSafeInteger(v)||v<0)fail();return v;}
// Send keys are provenance for NEW scoped sends, never a legacy conversation or
// a historical participant guess. File notices require committed private mapping
// AND the finalized same-scope upload intent. Never select text, filename or URL.
const sourceJoins=`FROM messages m
 JOIN aa_child_chat_send_keys sk ON sk.message_id=m.id AND sk.sender_id=m.remitente_id
 JOIN aa_child_chat_conversations c ON c.conversation_id=m.conversation_id
 JOIN aa_chat_assignment_epochs e ON e.id=c.epoch_id AND e.archived_at IS NULL
 JOIN aa_chat_assignment_heads h ON h.child_id=e.child_id AND h.epoch_id=e.id
 JOIN client_profiles cp ON cp.id=e.child_id AND cp.user_id=e.parent_id AND cp.assigned_therapist_id=e.therapist_id
 JOIN users p ON p.id=e.parent_id AND p.user_type='parent' AND p.status='active' AND p.is_verified=1
 JOIN users t ON t.id=e.therapist_id AND t.user_type='therapist' AND t.status='active' AND t.is_verified=1
 JOIN conversations v ON v.id=c.conversation_id AND v.is_active=1
 LEFT JOIN aa_private_chat_attachments pa ON pa.message_id=m.id
 LEFT JOIN aa_child_chat_upload_intents ui ON ui.message_id=m.id`;
const sourcePredicate=`m.remitente_id IN (e.parent_id,e.therapist_id) AND e.parent_id<>e.therapist_id AND m.attachment_url IS NULL
 AND ((m.tipo='texto' AND pa.message_id IS NULL AND ui.message_id IS NULL)
 OR (m.tipo='archivo' AND pa.message_id=m.id AND ui.message_id=m.id AND ui.sender_id=m.remitente_id AND ui.request_id=sk.request_id AND ui.payload_sha256=sk.payload_sha256 AND ui.child_id=e.child_id AND ui.epoch_id=e.id AND ui.conversation_id=c.conversation_id AND ui.finalized_at IS NOT NULL AND pa.blob_name=ui.blob_name AND pa.byte_length=ui.byte_length AND pa.content_sha256=ui.content_sha256 AND pa.download_extension=ui.download_extension))`;
// Exclude unusable recipient metadata from the bounded candidate batch, so one
// malformed account cannot starve later healthy scoped messages indefinitely.
const validRecipientSession=`((p.metadata IS NULL OR JSON_TYPE(p.metadata)='OBJECT') AND (t.metadata IS NULL OR JSON_TYPE(t.metadata)='OBJECT')
 AND (JSON_EXTRACT(IF(m.remitente_id=e.parent_id,t.metadata,p.metadata),'$.auth_session_version') IS NULL OR (JSON_TYPE(JSON_EXTRACT(IF(m.remitente_id=e.parent_id,t.metadata,p.metadata),'$.auth_session_version'))='INTEGER' AND JSON_EXTRACT(IF(m.remitente_id=e.parent_id,t.metadata,p.metadata),'$.auth_session_version') BETWEEN 0 AND 9007199254740991)))`;
const sourceFields=`CAST(m.id AS CHAR) AS message_id,CAST(m.remitente_id AS CHAR) AS sender_id,m.tipo AS message_type,m.leido AS message_read,CAST(e.child_id AS CHAR) AS child_id,CAST(e.parent_id AS CHAR) AS parent_id,CAST(e.therapist_id AS CHAR) AS therapist_id,e.id AS epoch_id,CAST(c.conversation_id AS CHAR) AS conversation_id,UNIX_TIMESTAMP(CURRENT_TIMESTAMP(3))*1000 AS now_ms`;
// Discovery is non-locking. Authorization then holds parent -> child -> therapist
// mutexes, re-reading the complete current tuple with a locking read afterward.
async function authorizeMessage(conn,{messageId,recipientId}){
 const mid=id(messageId),rid=recipientId===undefined?null:id(recipientId);
 const [look]=await conn.query(`SELECT ${sourceFields} ${sourceJoins} WHERE m.id=? AND ${sourcePredicate}`,[mid]);if(look.length!==1)fail();
 const b=look[0],parent=id(b.parent_id),child=id(b.child_id),therapist=id(b.therapist_id),sender=id(b.sender_id),recipient=sender===parent?therapist:sender===therapist?parent:null;if(!recipient||rid!==null&&rid!==recipient)fail();
 const [parents]=await conn.query('SELECT CAST(id AS CHAR) AS id,user_type,status,is_verified,CAST(metadata AS CHAR) AS metadata FROM users WHERE id=? FOR UPDATE',[parent]);
 const [children]=await conn.query('SELECT CAST(user_id AS CHAR) AS parent_id,CAST(assigned_therapist_id AS CHAR) AS therapist_id FROM client_profiles WHERE id=? FOR UPDATE',[child]);
 if(children.length!==1||String(children[0].parent_id)!==parent||String(children[0].therapist_id)!==therapist)fail();
 const [therapists]=await conn.query('SELECT CAST(id AS CHAR) AS id,user_type,status,is_verified,CAST(metadata AS CHAR) AS metadata FROM users WHERE id=? FOR UPDATE',[therapist]);
 for(const [rows,role,uid]of [[parents,'parent',parent],[therapists,'therapist',therapist]])if(rows.length!==1||String(rows[0].id)!==uid||rows[0].user_type!==role||rows[0].status!=='active'||![1,'1'].includes(rows[0].is_verified))fail();
 const [rows]=await conn.query(`SELECT ${sourceFields} ${sourceJoins} WHERE m.id=? AND ${sourcePredicate} FOR UPDATE`,[mid]);if(rows.length!==1)fail();const fresh=rows[0];
 for(const k of ['message_id','sender_id','message_type','child_id','parent_id','therapist_id','epoch_id','conversation_id'])if(String(fresh[k])!==String(b[k]))fail();epochId(fresh.epoch_id);id(fresh.conversation_id);
 return {...fresh,recipient_id:recipient,recipient_session_version:sessionVersion((recipient===parent?parents:therapists)[0].metadata),app_key:recipient===parent?'parents':'therapists'};
}
module.exports={authorizeMessage,sessionVersion,sourceJoins,sourcePredicate,sourceFields,validRecipientSession,fail};
