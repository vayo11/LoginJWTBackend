'use strict';
// Source-only server-internal eligibility checks. They never enqueue/send a
// notification, fabricate user claims, read transcript text or return room URLs.
// Caller owns active transaction. Recheck for each scheduler/inbox/dispatch read.
const {id,epochId}=require('../staged-child-chat/childChatCore.cjs');
const fail=(code,status=403)=>{throw Object.assign(new Error(code),{code,status});};
const active=(row,role)=>row&&row.user_type===role&&row.status==='active'&&[1,'1'].includes(row.is_verified);
async function participants(conn,childId,originalTherapistId){
 const [candidates]=await conn.query('SELECT CAST(user_id AS CHAR) AS parent_id,CAST(assigned_therapist_id AS CHAR) AS therapist_id FROM client_profiles WHERE id=?',[childId]);
 const candidate=candidates[0];if(candidates.length!==1||candidate.therapist_id===null||id(candidate.therapist_id)!==originalTherapistId)fail('MEETING_NOTICE_STALE');
 const parentId=id(candidate.parent_id),therapistId=id(candidate.therapist_id);
 const [parents]=await conn.query('SELECT CAST(id AS CHAR) AS id,user_type,status,is_verified FROM users WHERE id=? FOR UPDATE',[parentId]);
 const [children]=await conn.query('SELECT CAST(id AS CHAR) AS id,CAST(user_id AS CHAR) AS parent_id,CAST(assigned_therapist_id AS CHAR) AS therapist_id FROM client_profiles WHERE id=? FOR UPDATE',[childId]);
 if(children.length!==1||id(children[0].parent_id)!==parentId||children[0].therapist_id===null||id(children[0].therapist_id)!==therapistId)fail('MEETING_NOTICE_STALE');
 const [therapists]=await conn.query('SELECT CAST(id AS CHAR) AS id,user_type,status,is_verified FROM users WHERE id=? FOR UPDATE',[therapistId]);
 if(parents.length!==1||therapists.length!==1||!active(parents[0],'parent')||!active(therapists[0],'therapist'))fail('MEETING_NOTICE_STALE');
 return {parentId,therapistId};
}
async function authorizeScopedMeetingNotice(conn,{meetingId,revision,recipientId}){
 const mid=id(meetingId),recipient=id(recipientId);if(!Number.isSafeInteger(revision)||revision<1)fail('MEETING_NOTICE_INVALID',400);
 // Read exact event, not client-provided child/epoch/recipient payload data.
 const [candidates]=await conn.query('SELECT CAST(child_id AS CHAR) AS child_id,CAST(therapist_id AS CHAR) AS therapist_id FROM aa_scoped_meeting_outbox WHERE meeting_id=? AND revision=? AND recipient_id=?',[mid,revision,recipient]);
 if(candidates.length!==1)fail('MEETING_NOTICE_STALE');const childId=id(candidates[0].child_id);
 const pair=await participants(conn,childId,id(candidates[0].therapist_id));
 if(![pair.parentId,pair.therapistId].includes(recipient))fail('MEETING_NOTICE_STALE');
 const [rows]=await conn.query(`SELECT o.epoch_id,CAST(o.child_id AS CHAR) AS child_id,CAST(o.parent_id AS CHAR) AS parent_id,
  CAST(o.therapist_id AS CHAR) AS therapist_id,CAST(o.conversation_id AS CHAR) AS conversation_id,o.event_kind,
  b.epoch_id AS binding_epoch,CAST(b.child_id AS CHAR) AS binding_child,CAST(b.parent_id AS CHAR) AS binding_parent,
  CAST(b.therapist_id AS CHAR) AS binding_therapist,CAST(b.conversation_id AS CHAR) AS binding_conversation,
  h.epoch_id AS head_epoch,e.archived_at,CAST(e.child_id AS CHAR) AS epoch_child,CAST(e.parent_id AS CHAR) AS epoch_parent,
  CAST(e.therapist_id AS CHAR) AS epoch_therapist,CAST(c.conversation_id AS CHAR) AS mapped_conversation,v.is_active,
  CAST(m.client_profile_id AS CHAR) AS meeting_child,CAST(m.therapist_id AS CHAR) AS meeting_therapist,m.status,r.revision AS current_revision
  FROM aa_scoped_meeting_outbox o JOIN aa_scoped_meeting_bindings b ON b.meeting_id=o.meeting_id
  JOIN meetings m ON m.id=o.meeting_id JOIN aa_meeting_revisions r ON r.meeting_id=m.id
  JOIN aa_chat_assignment_heads h ON h.child_id=o.child_id JOIN aa_chat_assignment_epochs e ON e.id=h.epoch_id
  JOIN aa_child_chat_conversations c ON c.epoch_id=e.id JOIN conversations v ON v.id=c.conversation_id
  WHERE o.meeting_id=? AND o.revision=? AND o.recipient_id=? FOR UPDATE`,[mid,revision,recipient]);
 const row=rows[0];if(rows.length!==1)fail('MEETING_NOTICE_STALE');const eid=epochId(row.epoch_id),cid=id(row.conversation_id);
 if(row.binding_epoch!==eid||row.head_epoch!==eid||row.archived_at!==null||![1,'1'].includes(row.is_active)||row.current_revision!==revision||
  [row.child_id,row.binding_child,row.epoch_child,row.meeting_child].some(v=>id(v)!==childId)||
  [row.parent_id,row.binding_parent,row.epoch_parent].some(v=>id(v)!==pair.parentId)||
  [row.therapist_id,row.binding_therapist,row.epoch_therapist,row.meeting_therapist].some(v=>id(v)!==pair.therapistId)||
  [row.binding_conversation,row.mapped_conversation].some(v=>id(v)!==cid)||
  !['scheduled','in_progress','completed','cancelled'].includes(row.status)||!['scheduled','changed','cancelled'].includes(row.event_kind)||row.event_kind==='cancelled'&&row.status!=='cancelled'||row.event_kind!=='cancelled'&&row.status==='cancelled')fail('MEETING_NOTICE_STALE');
 return {meetingId:mid,revision,recipientId:recipient,scope:{childId,epochId:eid,conversationId:cid},eventKind:row.event_kind};
}
async function assertLegacyMeetingNotice(conn,{meetingId,recipientId}){
 const mid=id(meetingId),recipient=id(recipientId);
 const [rows]=await conn.query('SELECT CAST(client_profile_id AS CHAR) AS child_id,CAST(therapist_id AS CHAR) AS therapist_id FROM meetings WHERE id=?',[mid]);
 if(rows.length!==1)fail('MEETING_NOTICE_STALE');const childId=id(rows[0].child_id),pair=await participants(conn,childId,id(rows[0].therapist_id));
 if(![pair.parentId,pair.therapistId].includes(recipient))fail('MEETING_NOTICE_STALE');
 const [bindings]=await conn.query('SELECT epoch_id FROM aa_scoped_meeting_bindings WHERE meeting_id=? FOR UPDATE',[mid]);
 const [heads]=await conn.query('SELECT epoch_id FROM aa_chat_assignment_heads WHERE child_id=? FOR UPDATE',[childId]);
 if(bindings.length||heads.length)fail('SCOPED_MEETING_NOTICE_REQUIRED',409);
 for(const uid of [pair.parentId,pair.therapistId]){
  const [epochs]=await conn.query('SELECT id FROM aa_chat_assignment_epochs WHERE parent_id=? OR therapist_id=? LIMIT 1 FOR UPDATE',[uid,uid]);if(epochs.length)fail('SCOPED_MEETING_NOTICE_REQUIRED',409);
  const [neighbors]=await conn.query('SELECT CAST(id AS CHAR) AS child_id,CAST(user_id AS CHAR) AS parent_id,CAST(assigned_therapist_id AS CHAR) AS therapist_id FROM client_profiles WHERE user_id=? OR assigned_therapist_id=? LIMIT 1001 FOR UPDATE',[uid,uid]);
  if(neighbors.length>1000)fail('MEETING_NOTICE_STALE');
  for(const neighbor of neighbors){const [heads]=await conn.query('SELECT epoch_id FROM aa_chat_assignment_heads WHERE child_id=? FOR UPDATE',[id(neighbor.child_id)]);if(heads.length)fail('SCOPED_MEETING_NOTICE_REQUIRED',409);
   for(const participant of [neighbor.parent_id,neighbor.therapist_id].filter(v=>v!==null)){const [epochs]=await conn.query('SELECT id FROM aa_chat_assignment_epochs WHERE parent_id=? OR therapist_id=? LIMIT 1 FOR UPDATE',[id(participant),id(participant)]);if(epochs.length)fail('SCOPED_MEETING_NOTICE_REQUIRED',409);}
  }
 }
 // Schema errors deliberately propagate. No error means "send legacy" fallback.
 return true;
}
module.exports={authorizeScopedMeetingNotice,assertLegacyMeetingNotice};
