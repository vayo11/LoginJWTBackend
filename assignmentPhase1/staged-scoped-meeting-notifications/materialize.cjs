'use strict';
const {createHash}=require('node:crypto');
const {authorizeMeeting,fail}=require('./scopePolicy.cjs');
const {authorizeScopedMeetingNotice}=require('../staged-scoped-meetings/meetingNotificationPolicy.cjs');
const hash=s=>createHash('sha256').update(s).digest('hex').slice(0,12);
const localMs=s=>Date.parse(s.replace(' ','T')+'-05:00');
const utc=ms=>new Date(ms).toISOString().slice(0,19).replace('T',' ');
const lima=ms=>utc(ms-5*3600000);
async function insert(conn,b,{minutes=null,expiresAt=null,eventKind=null}={}){
 const title=b.kind==='meeting_reminder'?`Tu reunión comienza en ${minutes} minutos`:eventKind==='cancelled'?'Reunión cancelada':'Tienes una reunión programada';
 const body=b.kind==='meeting_reminder'?'Tienes una reunión próxima. Revisa Reuniones para ver los detalles.':'Hay una actualización en tus reuniones.';
 const key=`scoped-meeting:${b.meeting_id}:${b.revision}:${b.recipient_id}:${b.kind}:${minutes??0}:${minutes===null?'change':hash(b.local_at)}`;
 const [result]=await conn.query('INSERT IGNORE INTO aa_notifications (recipient_id,event_key,kind,client_id,conversation_id,title,body) VALUES (?,?,?,?,?,?,?)',[b.recipient_id,key,b.kind,b.child_id,b.conversation_id,title,body]);
 if(!result.affectedRows)return;
 const nid=String(result.insertId);
 await conn.query('INSERT INTO aa_notification_details (notification_id,entity_id,payload,expires_at) VALUES (?,?,?,?)',[nid,b.meeting_id,JSON.stringify({meetingId:b.meeting_id,revision:b.revision,childId:b.child_id,epochId:b.epoch_id,conversationId:b.conversation_id,...(minutes===null?{}:{minutes,scheduledAt:b.local_at})}),expiresAt]);
 await conn.query(`INSERT INTO aa_scoped_meeting_notification_bindings (notification_id,meeting_id,revision,recipient_id,recipient_session_version,child_id,parent_id,therapist_id,epoch_id,conversation_id,kind,minutes,scheduled_local,expires_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,[nid,b.meeting_id,b.revision,b.recipient_id,b.recipient_session_version,b.child_id,b.parent_id,b.therapist_id,b.epoch_id,b.conversation_id,b.kind,minutes,minutes===null?null:b.local_at,expiresAt]);
}
async function observeScopedMeetings(conn,now){
 if(!(now instanceof Date)||!Number.isFinite(now.getTime()))throw Error('NOTICE_CLOCK_INVALID');
 // Existing lifecycle transaction owns atomic materialization. Limit bounds work;
 // all unmaterialized changes remain in outbox for the next poll.
 const [events]=await conn.query('SELECT CAST(meeting_id AS CHAR) AS meeting_id,revision,CAST(recipient_id AS CHAR) AS recipient_id FROM aa_scoped_meeting_outbox WHERE dispatched_at IS NULL AND notice_suppressed_at IS NULL ORDER BY created_at,meeting_id LIMIT 100');
 for(const e of events){try{const b=await authorizeMeeting(conn,{meetingId:e.meeting_id,revision:e.revision,recipientId:e.recipient_id,kind:'meeting_changed'});const allowed=await authorizeScopedMeetingNotice(conn,{meetingId:e.meeting_id,revision:e.revision,recipientId:e.recipient_id});await insert(conn,b,{eventKind:allowed.eventKind});
 await conn.query('UPDATE aa_scoped_meeting_outbox SET dispatched_at=UTC_TIMESTAMP(3) WHERE meeting_id=? AND revision=? AND recipient_id=?',[e.meeting_id,e.revision,e.recipient_id]);
 }catch(error){if(!['SCOPED_MEETING_NOTICE_STALE','MEETING_NOTICE_STALE'].includes(error.code))throw error;await conn.query('UPDATE aa_scoped_meeting_outbox SET notice_suppressed_at=UTC_TIMESTAMP(3) WHERE meeting_id=? AND revision=? AND recipient_id=?',[e.meeting_id,e.revision,e.recipient_id]);}}
 const [meetings]=await conn.query(`SELECT CAST(m.id AS CHAR) AS meeting_id,r.revision,CAST(b.therapist_id AS CHAR) AS recipient_id FROM meetings m JOIN aa_scoped_meeting_bindings b ON b.meeting_id=m.id JOIN aa_meeting_revisions r ON r.meeting_id=m.id WHERE m.status='scheduled' AND m.scheduled_at>? AND m.scheduled_at<=DATE_ADD(?,INTERVAL 15 MINUTE) ORDER BY m.id`,[lima(now.getTime()),lima(now.getTime())]);
 for(const m of meetings){let b;try{b=await authorizeMeeting(conn,{meetingId:m.meeting_id,revision:m.revision,recipientId:m.recipient_id,kind:'meeting_reminder'});}catch(e){if(e.code==='SCOPED_MEETING_NOTICE_STALE')continue;throw e;}
 for(const minutes of [15,10,5]){const until=localMs(b.local_at)-now.getTime();if(!Number.isFinite(until))fail();if(until>minutes*60000||until<(minutes-1)*60000)continue;await insert(conn,b,{minutes,expiresAt:utc(localMs(b.local_at)-(minutes-1)*60000)});}}
}
module.exports={observeScopedMeetings,insert,localMs,lima};
