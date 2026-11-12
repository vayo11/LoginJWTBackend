'use strict';
const {id}=require('../staged-child-chat/childChatCore.cjs');
const {authorizeMeeting,fail}=require('./scopePolicy.cjs');
const {scopedInboxVisibility}=require('./inboxVisibility.cjs');
const {authorizeScopedMeetingNotice}=require('../staged-scoped-meetings/meetingNotificationPolicy.cjs');
async function authorizeNotice(conn,{notificationId,to,lease,deviceSessionVersion,deviceExpiresAt}){
 const nid=id(notificationId),rid=id(to);
 const [look]=await conn.query('SELECT CAST(meeting_id AS CHAR) AS meeting_id,revision,kind FROM aa_scoped_meeting_notification_bindings WHERE notification_id=?',[nid]);if(look.length!==1)fail();
 const b=await authorizeMeeting(conn,{meetingId:look[0].meeting_id,revision:look[0].revision,recipientId:rid,kind:look[0].kind});
 if(b.kind==='meeting_changed')await authorizeScopedMeetingNotice(conn,{meetingId:b.meeting_id,revision:b.revision,recipientId:rid});
 const [rows]=await conn.query(`SELECT nb.*,CAST(nb.recipient_id AS CHAR) AS recipient_id,CAST(nb.child_id AS CHAR) AS child_id,CAST(nb.parent_id AS CHAR) AS parent_id,CAST(nb.therapist_id AS CHAR) AS therapist_id,CAST(nb.conversation_id AS CHAR) AS conversation_id,CAST(nb.meeting_id AS CHAR) AS meeting_id,
 DATE_FORMAT(nb.scheduled_local,'%Y-%m-%d %H:%i:%s') AS scheduled_local,nb.expires_at IS NOT NULL AND nb.expires_at<=UTC_TIMESTAMP(3) AS expired
 FROM aa_scoped_meeting_notification_bindings nb JOIN aa_notifications n ON n.id=nb.notification_id AND n.recipient_id=nb.recipient_id AND n.kind=nb.kind AND n.client_id=nb.child_id AND n.conversation_id=nb.conversation_id
 WHERE nb.notification_id=? AND n.lock_token=? AND n.push_suppression_reason='scoped_notice_dispatch_pending' AND n.push_sent_at IS NULL AND n.push_suppressed_at IS NULL AND n.locked_until>CURRENT_TIMESTAMP(3) FOR UPDATE`,[nid,lease]);
 if(rows.length!==1)fail();const n=rows[0];for(const k of ['meeting_id','revision','recipient_id','child_id','parent_id','therapist_id','epoch_id','conversation_id','kind','recipient_session_version'])if(String(n[k])!==String(b[k]))fail();
 if(Number(n.expired)!==0||n.kind==='meeting_reminder'&&(![15,10,5].includes(n.minutes)||n.scheduled_local!==b.local_at||n.expires_at===null)||n.kind==='meeting_changed'&&n.minutes!==null)fail();
 const now=Number(b.now_ms);if(!Number.isFinite(now)||!Number.isSafeInteger(deviceSessionVersion)||deviceSessionVersion!==b.recipient_session_version||!Number.isSafeInteger(deviceExpiresAt)||deviceExpiresAt<=now)fail();
 return {protocol:'scoped-meeting-device-v1',notificationId:nid,to:rid,lease,deviceSessionVersion,deviceExpiresAt,type:n.kind,title:n.kind==='meeting_reminder'?'Recordatorio de reunión':'Actualización de reunión',body:'Revisa Reuniones para ver los detalles.'};
}
function createDeviceAuthorizer({db,sendDevice}){
 if(typeof db?.getConnection!=='function'||typeof sendDevice!=='function')throw Error('MEETING_NOTICE_HOST_REQUIRED');
 return async function authorizeAndSend(input){const conn=await db.getConnection();let discard=false,committing=false;
 try{await conn.beginTransaction();const notice=await authorizeNotice(conn,input);const result=await sendDevice({...notice,deviceRevision:input.deviceRevision});committing=true;await conn.commit();committing=false;return result;}
 catch(e){if(committing){discard=true;throw Object.assign(Error('SCOPED_NOTICE_COMMIT_UNKNOWN'),{code:'SCOPED_NOTICE_COMMIT_UNKNOWN',status:503});}try{await conn.rollback();}catch{discard=true;}throw e;}finally{if(discard)conn.destroy();else conn.release();}};
}
// No DB locks held across the initial socket orchestration. Actual device send
// below is re-authorized by the API with canonical locks held through provider I/O.
async function dispatchScopedMeetingNotice({db,notificationId,recipientId,lease,dispatch}){
 const nid=id(notificationId),rid=id(recipientId);const [bindings]=await db.query('SELECT notification_id FROM aa_scoped_meeting_notification_bindings WHERE notification_id=?',[nid]);if(bindings.length===0)return {handled:false};
 if(bindings.length!==1)throw Error('SCOPED_NOTICE_BINDING_INVALID');
 const [eligible]=await db.query(`SELECT n.id FROM aa_notifications n JOIN users r ON r.id=n.recipient_id WHERE n.id=? AND n.recipient_id=? AND n.lock_token=? AND ${scopedInboxVisibility}`,[nid,rid,lease]);
 if(eligible.length!==1){await db.query("UPDATE aa_notifications SET push_suppressed_at=UTC_TIMESTAMP(3),push_suppression_reason='stale_scoped_notice',lock_token=NULL,locked_until=NULL WHERE id=? AND lock_token=? AND push_sent_at IS NULL",[nid,lease]);return {handled:true,deliveredCount:0,uncertainCount:0,suppressed:true};}
 // Durable marker precedes external dispatch. A transport/JSON/process failure
 // cannot be replayed after lease expiry, even if the later suppression write fails.
 const [attempts]=await db.query('SELECT push_suppression_reason FROM aa_notifications WHERE id=? AND lock_token=?',[nid,lease]);
 if(attempts.length!==1)throw Error('SCOPED_NOTICE_LEASE_LOST');
 async function unknown(){let suppressionPersisted=true;try{await db.query("UPDATE aa_notifications SET push_suppressed_at=UTC_TIMESTAMP(3),push_suppression_reason='delivery_unknown',lock_token=NULL,locked_until=NULL WHERE id=? AND lock_token=? AND push_sent_at IS NULL",[nid,lease]);}catch{suppressionPersisted=false;}return {handled:true,deliveredCount:0,uncertainCount:1,suppressionPersisted};}
 if(['scoped_notice_dispatch_pending','delivery_unknown'].includes(attempts[0].push_suppression_reason))return unknown();
 const [reserved]=await db.query("UPDATE aa_notifications SET push_suppression_reason='scoped_notice_dispatch_pending' WHERE id=? AND lock_token=? AND push_sent_at IS NULL AND push_suppressed_at IS NULL AND push_suppression_reason IS NULL",[nid,lease]);
 if(reserved.affectedRows!==1)throw Error('SCOPED_NOTICE_DISPATCH_NOT_RESERVED');
 let result;try{result=await dispatch({protocol:'scoped-meeting-v1',notificationId:nid,to:rid,lease});
 if(!result||!Number.isSafeInteger(result.deliveredCount)||result.deliveredCount<0||!Number.isSafeInteger(result.uncertainCount)||result.uncertainCount<0)return unknown();
 }catch{return unknown();}
 if(result.uncertainCount>0)return unknown();
 try{if(result.deliveredCount>0)await db.query('UPDATE aa_notifications SET push_sent_at=UTC_TIMESTAMP(3),push_suppression_reason=NULL,lock_token=NULL,locked_until=NULL WHERE id=? AND lock_token=? AND push_suppressed_at IS NULL',[nid,lease]);
 else await db.query('UPDATE aa_notifications SET push_suppression_reason=NULL,lock_token=NULL,locked_until=NULL,push_available_at=DATE_ADD(CURRENT_TIMESTAMP(3),INTERVAL 30 SECOND) WHERE id=? AND lock_token=?',[nid,lease]);
 }catch{return unknown();}
 return {handled:true,...result};
}
module.exports={authorizeNotice,createDeviceAuthorizer,dispatchScopedMeetingNotice};
