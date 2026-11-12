'use strict';
const {id,epochId}=require('../staged-child-chat/childChatCore.cjs');
const fail=()=>{throw Object.assign(Error('SCOPED_MEETING_NOTICE_STALE'),{code:'SCOPED_MEETING_NOTICE_STALE',status:403});};
function sessionVersion(meta){if(meta==null)meta={};else if(typeof meta==='string'){try{meta=JSON.parse(meta);}catch{fail();}}if(!meta||typeof meta!=='object'||Array.isArray(meta))fail();const v=Object.hasOwn(meta,'auth_session_version')?meta.auth_session_version:0;if(!Number.isSafeInteger(v)||v<0)fail();return v;}
// Canonical parent -> child -> therapist locks, followed by head/epoch/meeting.
// No user claims are fabricated. This is a narrow server-internal notice policy.
async function authorizeMeeting(conn,{meetingId,revision,recipientId,kind}){
 const mid=id(meetingId),rid=id(recipientId);if(!Number.isSafeInteger(revision)||revision<1||!['meeting_changed','meeting_reminder'].includes(kind))fail();
 const [look]=await conn.query('SELECT CAST(child_id AS CHAR) AS child_id,CAST(parent_id AS CHAR) AS parent_id,CAST(therapist_id AS CHAR) AS therapist_id FROM aa_scoped_meeting_bindings WHERE meeting_id=?',[mid]);if(look.length!==1)fail();const p=look[0],child=id(p.child_id),parent=id(p.parent_id),therapist=id(p.therapist_id);
 if(rid!==(kind==='meeting_changed'?parent:therapist))fail();
 const [parents]=await conn.query('SELECT CAST(id AS CHAR) AS id,user_type,status,is_verified,CAST(metadata AS CHAR) AS metadata FROM users WHERE id=? FOR UPDATE',[parent]);
 const [children]=await conn.query('SELECT CAST(user_id AS CHAR) AS parent_id,CAST(assigned_therapist_id AS CHAR) AS therapist_id FROM client_profiles WHERE id=? FOR UPDATE',[child]);
 if(children.length!==1||String(children[0].parent_id)!==parent||String(children[0].therapist_id)!==therapist)fail();
 const [therapists]=await conn.query('SELECT CAST(id AS CHAR) AS id,user_type,status,is_verified,CAST(metadata AS CHAR) AS metadata FROM users WHERE id=? FOR UPDATE',[therapist]);
 for(const [rows,role,uid] of [[parents,'parent',parent],[therapists,'therapist',therapist]])if(rows.length!==1||String(rows[0].id)!==uid||rows[0].user_type!==role||rows[0].status!=='active'||![1,'1'].includes(rows[0].is_verified))fail();
 const [rows]=await conn.query(`SELECT b.*,CAST(b.meeting_id AS CHAR) AS meeting_id,CAST(b.child_id AS CHAR) AS child_id,CAST(b.parent_id AS CHAR) AS parent_id,CAST(b.therapist_id AS CHAR) AS therapist_id,CAST(b.conversation_id AS CHAR) AS conversation_id,
 r.revision,m.status,DATE_FORMAT(m.scheduled_at,'%Y-%m-%d %H:%i:%s') AS local_at,UNIX_TIMESTAMP(CURRENT_TIMESTAMP(3))*1000 AS now_ms
 FROM aa_scoped_meeting_bindings b JOIN meetings m ON m.id=b.meeting_id AND m.client_profile_id=b.child_id AND m.therapist_id=b.therapist_id
 JOIN aa_meeting_revisions r ON r.meeting_id=m.id
 JOIN aa_chat_assignment_heads h ON h.child_id=b.child_id AND h.epoch_id=b.epoch_id
 JOIN aa_chat_assignment_epochs e ON e.id=h.epoch_id AND e.child_id=b.child_id AND e.parent_id=b.parent_id AND e.therapist_id=b.therapist_id AND e.archived_at IS NULL
 JOIN aa_child_chat_conversations c ON c.epoch_id=e.id AND c.conversation_id=b.conversation_id
 JOIN conversations v ON v.id=c.conversation_id AND v.is_active=1 WHERE b.meeting_id=? FOR UPDATE`,[mid]);
 if(rows.length!==1)fail();const b=rows[0];if(id(b.child_id)!==child||id(b.parent_id)!==parent||id(b.therapist_id)!==therapist||b.revision!==revision||!['scheduled','in_progress','completed','cancelled'].includes(b.status)||kind==='meeting_reminder'&&b.status!=='scheduled')fail();epochId(b.epoch_id);id(b.conversation_id);
 if(!(b.provenance==='created_scoped'&&b.provenance_ref===null&&b.imported_at===null&&[0,'0'].includes(b.legacy_notes_private)||['verified_import','current_parent_approved'].includes(b.provenance)&&typeof b.provenance_ref==='string'&&b.provenance_ref.trim()&&b.imported_at!==null&&[1,'1'].includes(b.legacy_notes_private)))fail();
 return {...b,recipient_id:rid,kind,recipient_session_version:sessionVersion((rid===parent?parents:therapists)[0].metadata)};
}
module.exports={authorizeMeeting,sessionVersion,fail};
