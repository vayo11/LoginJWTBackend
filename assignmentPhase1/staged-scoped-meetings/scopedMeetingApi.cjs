'use strict';
// SOURCE-ONLY PREPARATION. Never mounted, no live DB, network, legacy notifications
// or external meeting-room provider. All schedule work owns one transaction.
const {createHash}=require('node:crypto');
const {id:unsignedId,epochId}=require('../staged-child-chat/childChatCore.cjs');
const fail=(code,status=403)=>{throw Object.assign(new Error(code),{code,status});};
const id=value=>{const v=unsignedId(value);if(BigInt(v)>2147483647n)fail('MEETING_INVALID_ID',400);return v;};
const scopeOf=x=>({childId:id(x?.childId),epochId:epochId(x?.epochId),conversationId:id(x?.conversationId)});
const revision=v=>{if(!Number.isSafeInteger(v)||v<1||v>4294967295)fail('MEETING_INVALID_REVISION',400);return v;};
const localMs=s=>Date.parse(s.replace(' ','T')+'-05:00');
const localAt=ms=>new Date(ms-5*3600000).toISOString().slice(0,19).replace('T',' ');
function dateInput(v){
 if(typeof v!=='string'||!/^\d{4}-\d{2}-\d{2}[T ](?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(v))fail('MEETING_INVALID_DATE',400);
 const s=v.replace('T',' ')+(v.length===16?':00':'');const ms=localMs(s);
 if(!Number.isFinite(ms)||localAt(ms)!==s||s.slice(0,4)<'1000')fail('MEETING_INVALID_DATE',400);return s;
}
function fields(input,allowed){
 if(!input||typeof input!=='object'||Array.isArray(input))fail('MEETING_INVALID_INPUT',400);
 for(const k of Object.keys(input))if(!['claims','childId','epochId','conversationId',...allowed].includes(k))fail('MEETING_INVALID_FIELD',400);
}
function schedule(input,old,clock){
 const type=input.type??old?.type,duration=input.duration??old?.duration_minutes??30;
 if(!['video','in_person'].includes(type)||!Number.isInteger(duration)||duration<5||duration>240)fail('MEETING_INVALID_SCHEDULE',400);
 const text=(value,max)=>{if(value===null||value===undefined)return null;if(typeof value!=='string'||value.length>max||/[\u0000]/.test(value))fail('MEETING_INVALID_TEXT',400);return value.trim()||null;};
 const address=text(input.address===undefined?old?.address:input.address,1000),notes=text(input.notes===undefined?old?.notes:input.notes,5000);
 if(type==='in_person'&&!address)fail('MEETING_ADDRESS_REQUIRED',400);
 const date=input.scheduledAt===undefined&&old?dateInput(old.local_at):dateInput(input.scheduledAt);
 if((!old||input.scheduledAt!==undefined)&&localMs(date)<=clock())fail('MEETING_FUTURE_DATE_REQUIRED',400);
 const status=input.status??old?.status??'scheduled';
 if(!['scheduled','in_progress','completed'].includes(status))fail('MEETING_INVALID_STATUS',400);
 return {type,duration,address,notes,date,status};
}
const SELECT=`SELECT CAST(m.id AS CHAR) AS id, CAST(m.therapist_id AS CHAR) AS therapist_id,
 CAST(m.client_profile_id AS CHAR) AS child_id,m.type,m.duration_minutes,m.status,m.address,m.notes,
 DATE_FORMAT(m.scheduled_at,'%Y-%m-%d %H:%i:%s') AS local_at,r.revision,
 b.epoch_id,CAST(b.child_id AS CHAR) AS bound_child_id,CAST(b.parent_id AS CHAR) AS parent_id,
 CAST(b.therapist_id AS CHAR) AS bound_therapist_id,CAST(b.conversation_id AS CHAR) AS conversation_id,
 b.provenance,b.provenance_ref,b.imported_at,b.legacy_notes_private,b.scoped_notes
 FROM meetings m JOIN aa_scoped_meeting_bindings b ON b.meeting_id=m.id
 JOIN aa_meeting_revisions r ON r.meeting_id=m.id`;
function validateMeeting(row,s){
 if(!row||id(row.child_id)!==s.childId||id(row.bound_child_id)!==s.childId||id(row.parent_id)!==s.parentId||
   id(row.therapist_id)!==s.therapistId||id(row.bound_therapist_id)!==s.therapistId||row.epoch_id!==s.epochId||id(row.conversation_id)!==s.conversationId||
   !['scheduled','in_progress','completed','cancelled'].includes(row.status)||!['video','in_person'].includes(row.type)||
   !Number.isInteger(row.duration_minutes)||row.duration_minutes<5||row.duration_minutes>240||
   !(row.provenance==='created_scoped'&&row.provenance_ref===null&&row.imported_at===null&&[0,'0'].includes(row.legacy_notes_private)||['verified_import','current_parent_approved'].includes(row.provenance)&&typeof row.provenance_ref==='string'&&row.provenance_ref.trim()&&row.imported_at!==null&&[1,'1'].includes(row.legacy_notes_private)))fail('MEETING_SCOPE_MISMATCH',409);
 id(row.id);revision(row.revision);dateInput(row.local_at);return row;
}
function serialize(row,s,{admin=false}={}){
 validateMeeting(row,s);
 const result={id:id(row.id),...scopeOf(s),type:row.type,scheduled_at:row.local_at.replace(' ','T')+'-05:00',scheduled_local:row.local_at,
  time_zone:'America/Lima',duration_minutes:row.duration_minutes,status:row.status,address:row.address??null,revision:row.revision};
 if(!admin)result.notes=[1,'1'].includes(row.legacy_notes_private)?row.scoped_notes??null:row.notes??null;
 return result;
}
function createScopedMeetingApi({pool,core,readCurrentSession,authorizeVideoPolicy,authorizeAdminSchedule,
 enqueueScopedNotice,verifyOriginalMeetingParticipants,legacySchedulePolicy='current-parent-approved-v1',coordinatedReady=false,clock=()=>Date.now()}={}){
 if(!pool||typeof pool.getConnection!=='function'||typeof core?.accessCurrentConversation!=='function'||typeof readCurrentSession!=='function'||
   typeof authorizeVideoPolicy!=='function'||typeof coordinatedReady!=='boolean'||typeof clock!=='function'||
   authorizeAdminSchedule!==undefined&&typeof authorizeAdminSchedule!=='function'||enqueueScopedNotice!==undefined&&typeof enqueueScopedNotice!=='function'||
   verifyOriginalMeetingParticipants!==undefined&&typeof verifyOriginalMeetingParticipants!=='function'||!['current-parent-approved-v1','review-required'].includes(legacySchedulePolicy))throw new TypeError('SCOPED_MEETING_DEPENDENCIES_REQUIRED');
 async function actor(conn,claims,{lock=true}={}){
  await readCurrentSession(conn,claims,{lock});const [rows]=await conn.query('SELECT CAST(id AS CHAR) AS id,user_type,status,is_verified FROM users WHERE id=?'+(lock?' FOR UPDATE':''),[id(claims?.id)]);
  const a=rows[0];if(rows.length!==1||id(a.id)!==id(claims.id)||a.status!=='active'||![1,'1'].includes(a.is_verified)||!['parent','therapist','admin','superadmin','center_admin'].includes(a.user_type))fail('MEETING_ACTOR_FORBIDDEN');return a;
 }
 async function access(conn,input,operation){
  const scope=scopeOf(input),who=await actor(conn,input.claims,{lock:false});
  const admin=['admin','superadmin','center_admin'].includes(who.user_type);let lockedCandidates;
  if(admin){
   if(!['update','cancel'].includes(operation)||typeof authorizeAdminSchedule!=='function')fail('MEETING_ADMIN_SCOPE_REQUIRED');
   // Separate scheduling authorization: never fabricate participant claims or call
   // chat core as a parent. Admin cannot read messages, notes or issue call tickets.
   const [candidates]=await conn.query('SELECT CAST(user_id AS CHAR) AS parent_id,CAST(assigned_therapist_id AS CHAR) AS therapist_id FROM client_profiles WHERE id=?',[scope.childId]);
   if(candidates.length!==1||candidates[0].therapist_id===null)fail('MEETING_ASSIGNMENT_REVOKED');
   lockedCandidates=candidates[0];
   await actor(conn,input.claims); // Admin writer prefix, then parent -> child -> therapist.
   const [parents]=await conn.query('SELECT CAST(id AS CHAR) AS id,user_type,status,is_verified FROM users WHERE id=? FOR UPDATE',[id(candidates[0].parent_id)]);
   const [lockedChildren]=await conn.query('SELECT CAST(id AS CHAR) AS id,CAST(user_id AS CHAR) AS parent_id,CAST(assigned_therapist_id AS CHAR) AS therapist_id FROM client_profiles WHERE id=? FOR UPDATE',[scope.childId]);
   if(lockedChildren.length!==1||String(lockedChildren[0].parent_id)!==String(candidates[0].parent_id)||String(lockedChildren[0].therapist_id)!==String(candidates[0].therapist_id))fail('MEETING_ASSIGNMENT_REVOKED');
   const [therapists]=await conn.query('SELECT CAST(id AS CHAR) AS id,user_type,status,is_verified FROM users WHERE id=? FOR UPDATE',[id(candidates[0].therapist_id)]);
   const users=[...parents,...therapists];
   for(const [uid,role] of [[candidates[0].parent_id,'parent'],[candidates[0].therapist_id,'therapist']])if(!users.some(u=>id(u.id)===id(uid)&&u.user_type===role&&u.status==='active'&&[1,'1'].includes(u.is_verified)))fail('MEETING_PARTICIPANT_INACTIVE');
   const currentActor=await actor(conn,input.claims);if(currentActor.user_type!==who.user_type)fail('MEETING_ACTOR_FORBIDDEN');
  }else{
   if(operation==='create'&&who.user_type!=='therapist'||['update','cancel'].includes(operation)&&who.user_type!=='therapist')fail('MEETING_THERAPIST_REQUIRED');
   const allowed=await core.accessCurrentConversation(conn,{claims:input.claims,...scope});
   if(JSON.stringify(scopeOf(allowed))!==JSON.stringify(scope))fail('MEETING_SCOPE_MISMATCH',409);
  }
  const [children]=await conn.query('SELECT CAST(id AS CHAR) AS id,CAST(user_id AS CHAR) AS parent_id,CAST(assigned_therapist_id AS CHAR) AS therapist_id FROM client_profiles WHERE id=? FOR UPDATE',[scope.childId]);
  const child=children[0];if(children.length!==1||id(child.id)!==scope.childId||child.therapist_id===null)fail('MEETING_ASSIGNMENT_REVOKED');
  const parentId=id(child.parent_id),therapistId=id(child.therapist_id);
  if(admin&&(id(lockedCandidates.parent_id)!==parentId||id(lockedCandidates.therapist_id)!==therapistId))fail('MEETING_ASSIGNMENT_REVOKED');
  if(!admin&&id(who.id)!==(who.user_type==='parent'?parentId:therapistId))fail('MEETING_PARTICIPANT_FORBIDDEN');
  const [heads]=await conn.query(`SELECT e.id,CAST(e.child_id AS CHAR) AS child_id,CAST(e.parent_id AS CHAR) AS parent_id,
   CAST(e.therapist_id AS CHAR) AS therapist_id,e.archived_at,CAST(c.conversation_id AS CHAR) AS conversation_id,v.is_active
   FROM aa_chat_assignment_heads h JOIN aa_chat_assignment_epochs e ON e.id=h.epoch_id
   JOIN aa_child_chat_conversations c ON c.epoch_id=e.id JOIN conversations v ON v.id=c.conversation_id WHERE h.child_id=? FOR UPDATE`,[scope.childId]);
  const h=heads[0];if(heads.length!==1||h.id!==scope.epochId||id(h.child_id)!==scope.childId||id(h.parent_id)!==parentId||id(h.therapist_id)!==therapistId||h.archived_at!==null||id(h.conversation_id)!==scope.conversationId||![1,'1'].includes(h.is_active))fail('MEETING_ASSIGNMENT_REVOKED');
  const current={...scope,parentId,therapistId,actorId:id(who.id),actorRole:who.user_type,admin};
  if(admin&&await authorizeAdminSchedule(conn,{claims:input.claims,...current,operation})!==true)fail('MEETING_ADMIN_SCOPE_REQUIRED');
  return current;
 }
 async function transaction(work){
  if(!coordinatedReady)fail('MEETING_COHORT_NOT_READY',503);
  const conn=await pool.getConnection();let commitStarted=false,committed=false,discard=false;
  try{await conn.beginTransaction();const result=await work(conn);commitStarted=true;await conn.commit();committed=true;return result;}
  catch(error){if(commitStarted&&!committed){discard=true;fail('MEETING_COMMIT_OUTCOME_UNKNOWN',503);}try{await conn.rollback();}catch{discard=true;}
   if(error.code==='ER_DUP_ENTRY')fail('MEETING_REQUEST_CONFLICT',409);throw error;
  }finally{if(discard){try{conn.destroy();}catch{}}else conn.release();}
 }
 async function finalCheck(conn,input,operation,s){const current=await access(conn,input,operation);if(JSON.stringify(current)!==JSON.stringify(s))fail('MEETING_ASSIGNMENT_REVOKED');}
 async function video(conn,input,s,data,operation){if(data.type==='video'&&['scheduled','in_progress'].includes(data.status)&&await authorizeVideoPolicy(conn,{claims:input.claims,...scopeOf(s),parentId:s.parentId,therapistId:s.therapistId,operation})!==true)fail('MEETING_VIDEO_POLICY_DENIED');}
 async function overlap(conn,s,data,excluded='0'){
  // Legacy appointments still reserve their real schedule slot. They are never
  // returned or reassigned to the new therapist; errors expose no old metadata.
  const [rows]=await conn.query(`SELECT id FROM meetings WHERE id<>? AND status IN ('scheduled','in_progress')
   AND (therapist_id=? OR client_profile_id=?) AND scheduled_at<DATE_ADD(?,INTERVAL ? MINUTE)
   AND DATE_ADD(scheduled_at,INTERVAL duration_minutes MINUTE)>? LIMIT 1 FOR UPDATE`,[excluded,s.therapistId,s.childId,data.date,data.duration,data.date]);
  if(rows.length)fail('MEETING_SCHEDULE_OVERLAP',409);
 }
 async function one(conn,meetingId,s){const [rows]=await conn.query(SELECT+' WHERE m.id=? AND b.epoch_id=? FOR UPDATE',[id(meetingId),s.epochId]);if(rows.length!==1)fail('MEETING_NOT_FOUND',404);return validateMeeting(rows[0],s);}
 async function resolveOnConnection(conn,input,s,{allowProof=false}={}){
  const meetingId=id(input.meetingId);
  const [bindings]=await conn.query('SELECT epoch_id FROM aa_scoped_meeting_bindings WHERE meeting_id=? FOR UPDATE',[meetingId]);
  if(bindings.length){if(bindings.length!==1||bindings[0].epoch_id!==s.epochId)fail('MEETING_PRIOR_ASSIGNMENT',409);return {row:await one(conn,meetingId,s),imported:false};}
  // Existing appointment rows remain untouched. Current owner is NOT historical
  // identity evidence: approved policy below is explicitly named as current-
  // parent scheduling authorization, never "verified original participant".
  const [rows]=await conn.query(`SELECT CAST(id AS CHAR) AS id,CAST(client_profile_id AS CHAR) AS child_id,CAST(therapist_id AS CHAR) AS therapist_id,
   type,status,DATE_FORMAT(scheduled_at,'%Y-%m-%d %H:%i:%s') AS local_at FROM meetings WHERE id=? FOR UPDATE`,[meetingId]);
  const row=rows[0];if(rows.length!==1||id(row.child_id)!==s.childId)fail('MEETING_NOT_FOUND',404);
  if(id(row.therapist_id)!==s.therapistId)return {needsReview:true,reason:'ORIGINAL_THERAPIST_CHANGED'};
  // A therapist returning after reassignment must not inherit their old meeting
  // into a fresh epoch. Initial controlled import is only for the first epoch.
  const [priorEpochs]=await conn.query('SELECT id FROM aa_chat_assignment_epochs WHERE child_id=? AND id<>? LIMIT 1 FOR UPDATE',[s.childId,s.epochId]);
  if(priorEpochs.length)return {needsReview:true,reason:'APPOINTMENT_ASSIGNMENT_REVIEW_REQUIRED'};
  if(!['scheduled','in_progress'].includes(row.status)||row.status==='scheduled'&&localMs(dateInput(row.local_at))<clock())return {needsReview:true,reason:'HISTORICAL_APPOINTMENT_UNBOUND'};
  if(legacySchedulePolicy==='current-parent-approved-v1'){
   await conn.query("INSERT INTO aa_scoped_meeting_bindings (meeting_id,epoch_id,child_id,parent_id,therapist_id,conversation_id,provenance,provenance_ref,imported_at,legacy_notes_private) VALUES (?,?,?,?,?,?,'current_parent_approved','current-parent-approved-v1',CURRENT_TIMESTAMP(3),1)",[meetingId,s.epochId,s.childId,s.parentId,s.therapistId,s.conversationId]);
   await conn.query('INSERT IGNORE INTO aa_meeting_revisions (meeting_id) VALUES (?)',[meetingId]);
   return {row:await one(conn,meetingId,s),imported:true};
  }
  if(!allowProof||typeof verifyOriginalMeetingParticipants!=='function')return {needsReview:true,reason:'ORIGINAL_PARENT_PROOF_REQUIRED'};
  // Adapter must read immutable, verified original participant evidence from an
  // approved source in this transaction. Current cp.user_id alone is forbidden.
  const proof=await verifyOriginalMeetingParticipants(conn,{meetingId,...scopeOf(s),parentId:s.parentId,therapistId:s.therapistId});
  if(!proof||proof.verified!==true||proof.immutable!==true||typeof proof.provenanceRef!=='string'||!proof.provenanceRef.trim()||proof.provenanceRef.length>255||
   id(proof.childId)!==s.childId||id(proof.parentId)!==s.parentId||id(proof.therapistId)!==s.therapistId)return {needsReview:true,reason:'ORIGINAL_PARTICIPANT_PROOF_REQUIRED'};
  await conn.query("INSERT INTO aa_scoped_meeting_bindings (meeting_id,epoch_id,child_id,parent_id,therapist_id,conversation_id,provenance,provenance_ref,imported_at,legacy_notes_private) VALUES (?,?,?,?,?,?,'verified_import',?,CURRENT_TIMESTAMP(3),1)",[meetingId,s.epochId,s.childId,s.parentId,s.therapistId,s.conversationId,proof.provenanceRef.trim()]);
  // Establish revision metadata only if absent. Existing revision is never reset.
  await conn.query('INSERT IGNORE INTO aa_meeting_revisions (meeting_id) VALUES (?)',[meetingId]);
  return {row:await one(conn,meetingId,s),imported:true};
 }
 async function resolveExisting(input){
  fields(input,['meetingId']);id(input.meetingId);
  return transaction(async conn=>{const s=await access(conn,input,'resolve');const result=await resolveOnConnection(conn,input,s,{allowProof:true});await finalCheck(conn,input,'resolve',s);
   return {scope:scopeOf(s),meetingId:id(input.meetingId),...(result.needsReview?{meeting:null,needsReview:true,reason:result.reason}:{meeting:serialize(result.row,s),needsReview:false,imported:result.imported})};});
 }
 async function resolve(input){
  fields(input,['meetingId']);const meetingId=id(input.meetingId),keys=['childId','epochId','conversationId'];
  const hasScope=keys.some(k=>input[k]!==undefined);if(hasScope&&!keys.every(k=>input[k]!==undefined))fail('MEETING_SCOPE_REQUIRED',400);
  return transaction(async conn=>{
   const who=await actor(conn,input.claims,{lock:false});if(!['parent','therapist'].includes(who.user_type))fail('MEETING_PARTICIPANT_FORBIDDEN');
   const [maps]=await conn.query('SELECT epoch_id,CAST(child_id AS CHAR) AS child_id,CAST(conversation_id AS CHAR) AS conversation_id FROM aa_scoped_meeting_bindings WHERE meeting_id=?',[meetingId]);
   if(maps.length>1)fail('MEETING_SCOPE_MISMATCH',409);
   let derived;
   if(!hasScope){
    // Resolve the single authoritative child/head for this meeting ID only. No
    // broad directory scan and no caller-supplied participant identity.
    const [current]=await conn.query(`SELECT CAST(cp.id AS CHAR) AS child_id,h.epoch_id,CAST(c.conversation_id AS CHAR) AS conversation_id
     FROM meetings m JOIN client_profiles cp ON cp.id=m.client_profile_id JOIN aa_chat_assignment_heads h ON h.child_id=cp.id
     JOIN aa_child_chat_conversations c ON c.epoch_id=h.epoch_id WHERE m.id=?`,[meetingId]);
    if(current.length!==1)fail('MEETING_SCOPE_REVIEW_REQUIRED',409);derived=current[0];
   }
   const source=derived??maps[0];
   const requested=hasScope?scopeOf(input):scopeOf({childId:source.child_id,epochId:source.epoch_id,conversationId:source.conversation_id});
   const scoped={claims:input.claims,...requested},s=await access(conn,scoped,'resolve');
   if(maps.length&&id(maps[0].child_id)!==s.childId)fail('MEETING_NOT_FOUND',404);
   if(maps.length&&maps[0].epoch_id!==s.epochId){await finalCheck(conn,scoped,'resolve',s);return {scope:requested,meeting:null,needsReview:true,reason:'PREVIOUS_ASSIGNMENT'};}
   if(!maps.length){
    const found=await resolveOnConnection(conn,{...scoped,meetingId},s);await finalCheck(conn,scoped,'resolve',s);
    return found.needsReview?{scope:requested,meeting:null,needsReview:true,reason:found.reason}:{scope:requested,meeting:serialize(found.row,s),partnerId:s.actorRole==='parent'?s.therapistId:s.parentId,needsReview:false};
   }
   const row=await one(conn,meetingId,s);await finalCheck(conn,scoped,'resolve',s);
   return {scope:requested,meeting:serialize(row,s),partnerId:s.actorRole==='parent'?s.therapistId:s.parentId,needsReview:false};
  });
 }
 async function authorizeMeetingCall(conn,{claims,scope,meetingId}){
  if(!coordinatedReady)fail('MEETING_COHORT_NOT_READY',503);
  if(!conn||typeof conn.query!=='function')throw new TypeError('MEETING_ACTIVE_TRANSACTION_REQUIRED');
  // The signaling service owns this active transaction; this helper does not
  // begin, commit or release it and authorization is not a reusable capability.
  const input={claims,...scopeOf(scope),meetingId:id(meetingId)},s=await access(conn,input,'call');
  const resolved=await resolveOnConnection(conn,input,s);if(resolved.needsReview)fail('MEETING_SCOPE_REVIEW_REQUIRED',409);
  const row=resolved.row;if(row.type!=='video'||!['scheduled','in_progress'].includes(row.status))fail('MEETING_CALL_UNAVAILABLE',409);
  await video(conn,input,s,{type:row.type,status:row.status},'call');await finalCheck(conn,input,'call',s);
  return {scope:scopeOf(s),meetingId:id(row.id),parentId:s.parentId,therapistId:s.therapistId,revision:row.revision,status:row.status,
   scheduledAt:row.local_at.replace(' ','T')+'-05:00',durationMinutes:row.duration_minutes};
 }
 async function notice(conn,s,meetingId,rev,kind){
  const event={meetingId:id(meetingId),revision:revision(rev),recipientId:s.parentId,...scopeOf(s),parentId:s.parentId,therapistId:s.therapistId,eventKind:kind};
  // Injection is DB-outbox-only, within this transaction. No email/socket/push,
  // contact details, notes, address, meeting_link or previous conversation data.
  if(enqueueScopedNotice)return enqueueScopedNotice(conn,Object.freeze(event));
  await conn.query(`INSERT INTO aa_scoped_meeting_outbox (meeting_id,revision,recipient_id,child_id,epoch_id,conversation_id,parent_id,therapist_id,event_kind)
   VALUES (?,?,?,?,?,?,?,?,?)`,[event.meetingId,event.revision,event.recipientId,event.childId,event.epochId,event.conversationId,event.parentId,event.therapistId,event.eventKind]);
 }
 async function reconcileCurrentAppointments(conn,input,s){
  if(legacySchedulePolicy!=='current-parent-approved-v1')return;
  const [unbound]=await conn.query(`SELECT CAST(m.id AS CHAR) AS id FROM meetings m LEFT JOIN aa_scoped_meeting_bindings b ON b.meeting_id=m.id
   WHERE m.client_profile_id=? AND m.therapist_id=? AND m.status='scheduled' AND m.scheduled_at>=? AND b.meeting_id IS NULL ORDER BY m.scheduled_at,m.id LIMIT 101 FOR UPDATE`,[s.childId,s.therapistId,localAt(clock())]);
  if(unbound.length>100)fail('MEETING_RECONCILIATION_LIMIT',503);
  for(const row of unbound)await resolveOnConnection(conn,{...input,meetingId:id(row.id)},s);
 }
 async function reviewSchedules(conn,s,cursor,limit){
  if(s.actorRole!=='parent')return {reviewMeetings:[],nextReviewAfter:null};
  const [rows]=await conn.query(`SELECT CAST(m.id AS CHAR) AS id,m.type,m.status,m.duration_minutes,
   DATE_FORMAT(m.scheduled_at,'%Y-%m-%d %H:%i:%s') AS local_at
   FROM meetings m LEFT JOIN aa_scoped_meeting_bindings b ON b.meeting_id=m.id
   WHERE m.client_profile_id=? AND m.status IN ('scheduled','in_progress') AND m.scheduled_at>=?
   AND (b.meeting_id IS NULL OR b.epoch_id<>?)${cursor?' AND (m.scheduled_at>? OR (m.scheduled_at=? AND m.id>?))':''}
   ORDER BY m.scheduled_at,m.id LIMIT ${limit+1} FOR UPDATE`,[s.childId,localAt(clock()),s.epochId,...(cursor?[cursor.date,cursor.date,cursor.id]:[])]);
  const reviewMeetings=rows.slice(0,limit).map(r=>({id:id(r.id),scope:null,type:r.type,status:r.status,duration_minutes:r.duration_minutes,
   scheduled_at:dateInput(r.local_at).replace(' ','T')+'-05:00',scheduled_local:r.local_at,time_zone:'America/Lima',needsReview:true,reason:'APPOINTMENT_ASSIGNMENT_REVIEW_REQUIRED'}));
  const last=reviewMeetings.at(-1);return {reviewMeetings,nextReviewAfter:rows.length>limit?{scheduledAt:last.scheduled_local,meetingId:last.id}:null};
 }
 async function list(input){
  fields(input,['limit','afterScheduledAt','afterMeetingId','reviewAfterScheduledAt','reviewAfterMeetingId']);const limit=input.limit??50;if(!Number.isInteger(limit)||limit<1||limit>100)fail('MEETING_INVALID_LIMIT',400);
  const hasCursor=input.afterScheduledAt!==undefined||input.afterMeetingId!==undefined;
  const cursor=hasCursor?{date:dateInput(input.afterScheduledAt),id:id(input.afterMeetingId)}:null;
  const hasReview=input.reviewAfterScheduledAt!==undefined||input.reviewAfterMeetingId!==undefined;
  const reviewCursor=hasReview?{date:dateInput(input.reviewAfterScheduledAt),id:id(input.reviewAfterMeetingId)}:null;
  return transaction(async conn=>{const s=await access(conn,input,'list');
   await reconcileCurrentAppointments(conn,input,s);
   const [rows]=await conn.query(SELECT+` WHERE b.epoch_id=?${cursor?' AND (m.scheduled_at>? OR (m.scheduled_at=? AND m.id>?))':''} ORDER BY m.scheduled_at ASC,m.id ASC LIMIT ${limit+1} FOR UPDATE`,[s.epochId,...(cursor?[cursor.date,cursor.date,cursor.id]:[])]);
   const meetings=rows.slice(0,limit).map(r=>serialize(r,s)),review=await reviewSchedules(conn,s,reviewCursor,limit);await finalCheck(conn,input,'list',s);
   const last=meetings.at(-1);return {scope:scopeOf(s),meetings,...review,nextAfter:rows.length>limit?{scheduledAt:last.scheduled_local,meetingId:last.id}:null};});
 }
 async function next(input){fields(input,[]);return transaction(async conn=>{const s=await access(conn,input,'next');
  await reconcileCurrentAppointments(conn,input,s);
  const [rows]=await conn.query(SELECT+" WHERE b.epoch_id=? AND m.status='scheduled' AND m.scheduled_at>=? ORDER BY m.scheduled_at ASC,m.id ASC LIMIT 1 FOR UPDATE",[s.epochId,localAt(clock())]);
  const nextMeeting=rows.length?serialize(rows[0],s):null;await finalCheck(conn,input,'next',s);return {scope:scopeOf(s),nextMeeting};});}
 async function create(input){
  fields(input,['type','scheduledAt','duration','address','notes','clientRequestId']);const scope=scopeOf(input),requestId=epochId(input.clientRequestId);
  // Validate shape immediately; future-date check is intentionally after a replay
  // lookup so a timed-out successful request remains recoverable later.
  const data=schedule(input,null,()=>-Infinity);
  const digest=createHash('sha256').update(JSON.stringify([id(input.claims?.id),scope,data])).digest('hex');
  return transaction(async conn=>{const s=await access(conn,input,'create');
   const [keys]=await conn.query('SELECT payload_sha256,CAST(meeting_id AS CHAR) AS meeting_id FROM aa_scoped_meeting_create_keys WHERE actor_id=? AND request_id=? FOR UPDATE',[s.actorId,requestId]);
   if(keys.length){if(keys.length!==1||keys[0].payload_sha256!==digest||keys[0].meeting_id===null)fail('MEETING_REQUEST_CONFLICT',409);const row=await one(conn,keys[0].meeting_id,s);await finalCheck(conn,input,'create',s);return {scope,meeting:serialize(row,s),duplicate:true};}
   if(localMs(data.date)<=clock())fail('MEETING_FUTURE_DATE_REQUIRED',400);
   await video(conn,input,s,data,'schedule-create');await overlap(conn,s,data);
   await conn.query('INSERT INTO aa_scoped_meeting_create_keys (actor_id,request_id,payload_sha256) VALUES (?,?,?)',[s.actorId,requestId,digest]);
   const [result]=await conn.query("INSERT INTO meetings (therapist_id,client_profile_id,type,scheduled_at,duration_minutes,status,meeting_link,address,notes) VALUES (?,?,?,?,?,'scheduled',NULL,?,?)",[s.therapistId,s.childId,data.type,data.date,data.duration,data.address,data.notes]);
   const meetingId=id(result.insertId);
   await conn.query("INSERT INTO aa_scoped_meeting_bindings (meeting_id,epoch_id,child_id,parent_id,therapist_id,conversation_id,provenance) VALUES (?,?,?,?,?,?,'created_scoped')",[meetingId,s.epochId,s.childId,s.parentId,s.therapistId,s.conversationId]);
   await conn.query('INSERT INTO aa_meeting_revisions (meeting_id) VALUES (?)',[meetingId]);
   await conn.query('UPDATE aa_scoped_meeting_create_keys SET meeting_id=? WHERE actor_id=? AND request_id=?',[meetingId,s.actorId,requestId]);
   await notice(conn,s,meetingId,1,'scheduled');const row=await one(conn,meetingId,s);await finalCheck(conn,input,'create',s);await video(conn,input,s,data,'schedule-create');
   return {scope,meeting:serialize(row,s),duplicate:false};});
 }
 async function mutate(input,cancel){
  fields(input,['meetingId','expectedRevision',...(cancel?[]:['type','scheduledAt','duration','address','notes','status'])]);
  const meetingId=id(input.meetingId),expected=revision(input.expectedRevision),operation=cancel?'cancel':'update';
  return transaction(async conn=>{const s=await access(conn,input,operation),resolved=await resolveOnConnection(conn,{...input,meetingId},s);
   if(resolved.needsReview)fail('MEETING_SCOPE_REVIEW_REQUIRED',409);const old=resolved.row;
   if(old.revision!==expected)fail('MEETING_REVISION_CONFLICT',409);
   if(old.status==='cancelled')fail('MEETING_ALREADY_CANCELLED',409);
   if(old.revision===4294967295)fail('MEETING_REVISION_EXHAUSTED',409);
   if(s.admin&&Object.hasOwn(input,'notes'))fail('MEETING_ADMIN_CLINICAL_FIELD_FORBIDDEN');
   if(cancel)await conn.query("UPDATE meetings SET status='cancelled' WHERE id=?",[meetingId]);
   else{const data=schedule(input,old,clock);await video(conn,input,s,data,'schedule-update');if(['scheduled','in_progress'].includes(data.status))await overlap(conn,s,data,meetingId);
    const preserveNotes=[1,'1'].includes(old.legacy_notes_private);
    await conn.query('UPDATE meetings SET type=?,scheduled_at=?,duration_minutes=?,address=?,notes=?,status=? WHERE id=?',[data.type,data.date,data.duration,data.address,preserveNotes?old.notes:data.notes,data.status,meetingId]);
    if(preserveNotes&&input.notes!==undefined)await conn.query('UPDATE aa_scoped_meeting_bindings SET scoped_notes=? WHERE meeting_id=? AND epoch_id=?',[data.notes,meetingId,s.epochId]);}
   // Optimistic revisions prevent stale forms from silently replacing schedules.
   const [changed]=await conn.query('UPDATE aa_meeting_revisions SET revision=revision+1 WHERE meeting_id=? AND revision=?',[meetingId,expected]);
   if(changed.affectedRows!==1)fail('MEETING_REVISION_CONFLICT',409);
   await notice(conn,s,meetingId,expected+1,cancel?'cancelled':'changed');const row=await one(conn,meetingId,s);await finalCheck(conn,input,operation,s);
   if(!cancel)await video(conn,input,s,{type:row.type,status:row.status},'schedule-update');
   return {scope:scopeOf(s),meeting:serialize(row,s,{admin:s.admin})};});
 }
 return Object.freeze({list,next,create,update:input=>mutate(input,false),cancel:input=>mutate(input,true),resolve,resolveExisting,authorizeMeetingCall});
}
module.exports={createScopedMeetingApi,dateInput,scopeOf};
