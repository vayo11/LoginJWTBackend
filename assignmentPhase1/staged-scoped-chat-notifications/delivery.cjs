'use strict';
const {id,epochId}=require('../staged-child-chat/childChatCore.cjs');
const {authorizeMessage,fail}=require('./scopePolicy.cjs');
const {scopedChatInboxVisibility}=require('./inboxVisibility.cjs');
async function authorizeNotice(conn,{notificationId,to,lease,deviceSessionVersion,deviceExpiresAt,deviceRevision}){
 const nid=id(notificationId),rid=id(to);epochId(deviceRevision);if(typeof lease!=='string'||!lease||lease.length>128)fail();
 const [look]=await conn.query('SELECT CAST(message_id AS CHAR) AS message_id FROM aa_scoped_chat_notification_bindings WHERE notification_id=?',[nid]);if(look.length!==1)fail();
 const b=await authorizeMessage(conn,{messageId:look[0].message_id,recipientId:rid});if(![0,'0'].includes(b.message_read))fail();
 const [rows]=await conn.query(`SELECT nb.*,CAST(nb.message_id AS CHAR) AS message_id,CAST(nb.sender_id AS CHAR) AS sender_id,CAST(nb.recipient_id AS CHAR) AS recipient_id,CAST(nb.child_id AS CHAR) AS child_id,CAST(nb.parent_id AS CHAR) AS parent_id,CAST(nb.therapist_id AS CHAR) AS therapist_id,CAST(nb.conversation_id AS CHAR) AS conversation_id
 FROM aa_scoped_chat_notification_bindings nb JOIN aa_notifications n ON n.id=nb.notification_id JOIN users r ON r.id=n.recipient_id
 WHERE nb.notification_id=? AND n.lock_token=? AND n.push_suppression_reason='scoped_notice_dispatch_pending' AND n.read_at IS NULL AND n.push_sent_at IS NULL AND n.push_suppressed_at IS NULL AND EXISTS (SELECT 1 FROM messages unread WHERE unread.id=n.message_id AND unread.leido=0) AND n.locked_until>CURRENT_TIMESTAMP(3) AND ${scopedChatInboxVisibility} FOR UPDATE`,[nid,lease]);
 if(rows.length!==1)fail();const n=rows[0];for(const k of ['message_id','sender_id','recipient_id','child_id','parent_id','therapist_id','epoch_id','conversation_id','message_type','recipient_session_version'])if(String(n[k])!==String(b[k]))fail();
 const now=Number(b.now_ms);if(!Number.isFinite(now)||!Number.isSafeInteger(deviceSessionVersion)||deviceSessionVersion!==b.recipient_session_version||!Number.isSafeInteger(deviceExpiresAt)||deviceExpiresAt<=now)fail();
 return {protocol:'scoped-chat-device-v1',notificationId:nid,to:rid,lease,deviceRevision,deviceSessionVersion,deviceExpiresAt,appKey:b.app_key,type:'message',title:'Nuevo mensaje',body:'Tienes un nuevo mensaje. Abre el chat para verlo.'};
}
function createDeviceAuthorizer({db,sendDevice}){
 if(typeof db?.getConnection!=='function'||typeof sendDevice!=='function')throw Error('CHAT_NOTICE_HOST_REQUIRED');
 return async function authorizeAndSend(input){const conn=await db.getConnection();let discard=false,committing=false;
 try{await conn.beginTransaction();const notice=await authorizeNotice(conn,input);const result=await sendDevice(notice);committing=true;await conn.commit();committing=false;return result;}
 catch(e){if(committing){discard=true;throw Object.assign(Error('SCOPED_NOTICE_COMMIT_UNKNOWN'),{code:'SCOPED_NOTICE_COMMIT_UNKNOWN',status:503});}try{await conn.rollback();}catch{discard=true;}throw e;}finally{if(discard)conn.destroy();else conn.release();}};
}
// Initial orchestration holds no recursive DB locks. Each actual direct device
// send is separately authorized under canonical DB locks by the existing API.
async function dispatchScopedChatNotice({db,notificationId,recipientId,lease,dispatch}){
 const nid=id(notificationId),rid=id(recipientId);const [bindings]=await db.query('SELECT notification_id FROM aa_scoped_chat_notification_bindings WHERE notification_id=?',[nid]);if(bindings.length===0)return {handled:false};if(bindings.length!==1)throw Error('SCOPED_CHAT_NOTICE_BINDING_INVALID');
 const [eligible]=await db.query(`SELECT n.id FROM aa_notifications n JOIN users r ON r.id=n.recipient_id WHERE n.id=? AND n.recipient_id=? AND n.lock_token=? AND n.read_at IS NULL AND n.push_sent_at IS NULL AND n.push_suppressed_at IS NULL AND EXISTS (SELECT 1 FROM messages unread WHERE unread.id=n.message_id AND unread.leido=0) AND n.locked_until>CURRENT_TIMESTAMP(3) AND ${scopedChatInboxVisibility}`,[nid,rid,lease]);
 if(eligible.length!==1){await db.query("UPDATE aa_notifications SET push_suppressed_at=UTC_TIMESTAMP(3),push_suppression_reason='stale_scoped_chat_notice',lock_token=NULL,locked_until=NULL WHERE id=? AND lock_token=? AND push_sent_at IS NULL AND push_suppressed_at IS NULL",[nid,lease]);return {handled:true,deliveredCount:0,uncertainCount:0,suppressed:true};}
 // Durable marker precedes external dispatch. A transport/JSON/process failure
 // cannot be replayed after lease expiry, even if the later suppression write fails.
 const [attempts]=await db.query('SELECT push_suppression_reason FROM aa_notifications WHERE id=? AND lock_token=?',[nid,lease]);
 if(attempts.length!==1)throw Error('SCOPED_NOTICE_LEASE_LOST');
 async function unknown(){let suppressionPersisted=true;try{await db.query("UPDATE aa_notifications SET push_suppressed_at=UTC_TIMESTAMP(3),push_suppression_reason='delivery_unknown',lock_token=NULL,locked_until=NULL WHERE id=? AND lock_token=? AND push_sent_at IS NULL",[nid,lease]);}catch{suppressionPersisted=false;}return {handled:true,deliveredCount:0,uncertainCount:1,suppressionPersisted};}
 if(['scoped_notice_dispatch_pending','delivery_unknown'].includes(attempts[0].push_suppression_reason))return unknown();
 const [reserved]=await db.query("UPDATE aa_notifications SET push_suppression_reason='scoped_notice_dispatch_pending' WHERE id=? AND lock_token=? AND push_sent_at IS NULL AND push_suppressed_at IS NULL AND push_suppression_reason IS NULL",[nid,lease]);
 if(reserved.affectedRows!==1)throw Error('SCOPED_NOTICE_DISPATCH_NOT_RESERVED');
 let result;try{result=await dispatch({protocol:'scoped-chat-v1',notificationId:nid,to:rid,lease});
 if(!result||!Number.isSafeInteger(result.deliveredCount)||result.deliveredCount<0||!Number.isSafeInteger(result.uncertainCount)||result.uncertainCount<0)return unknown();
 }catch{return unknown();}
 if(result.uncertainCount>0)return unknown();
 try{if(result.deliveredCount>0)await db.query('UPDATE aa_notifications SET push_sent_at=UTC_TIMESTAMP(3),push_suppression_reason=NULL,lock_token=NULL,locked_until=NULL WHERE id=? AND lock_token=? AND push_suppressed_at IS NULL',[nid,lease]);
 else await db.query('UPDATE aa_notifications SET push_suppression_reason=NULL,lock_token=NULL,locked_until=NULL,push_available_at=DATE_ADD(CURRENT_TIMESTAMP(3),INTERVAL 30 SECOND) WHERE id=? AND lock_token=?',[nid,lease]);
 }catch{return unknown();}
 return {handled:true,...result};
}
module.exports={authorizeNotice,createDeviceAuthorizer,dispatchScopedChatNotice};
