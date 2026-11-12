'use strict';
// LOCAL PREPARATION ONLY. Import performs no IO. All SQL is caller-owned.
const {createHash}=require('node:crypto');
const {epochId}=require('../staged-child-chat/childChatCore.cjs');
const fail=(code='CONTINUITY_REVIEW_REQUIRED',status=503)=>{throw Object.assign(Error(code),{code,status});};
const id=x=>{if(typeof x==='number'&&Number.isSafeInteger(x))x=String(x);if(typeof x!=='string'||!/^[1-9]\d{0,9}$/.test(x)||BigInt(x)>2147483647n)fail('CONTINUITY_INVALID_ID',400);return x;};
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const digest=x=>{if(typeof x!=='string'||!/^[a-f0-9]{64}$/.test(x))fail();return x;};
const active=v=>v===1||v==='1';
function timestamp(v){if(!(v instanceof Date)&&!(typeof v==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v)))fail('CONTINUITY_TIMESTAMP_INVALID');const d=new Date(v);if(!Number.isFinite(d.getTime())||typeof v==='string'&&d.toISOString()!==v)fail('CONTINUITY_TIMESTAMP_INVALID');return d.toISOString();}
function parseMetadata(v){if(v===null)return {};if(typeof v==='string'){try{v=JSON.parse(v);}catch{fail();}}if(!v||typeof v!=='object'||Array.isArray(v))fail();return v;}
function pair(row){let p=row.participants;if(typeof p==='string'){try{p=JSON.parse(p);}catch{fail();}}if(!Array.isArray(p)||p.length!==2)fail();p=p.map(id);if(p[0]===p[1]||row.tipo!=='individual'||!active(row.is_active)||!p.includes(id(row.creator_id)))fail();return p.sort((a,b)=>BigInt(a)<BigInt(b)?-1:1);}
function provenance(row,parentId,therapistId){const p=pair(row);if(!p.includes(id(parentId))||!p.includes(id(therapistId)))fail();return hash({conversationId:id(row.conversation_id),participants:p,creatorId:id(row.creator_id),type:row.tipo,createdAt:timestamp(row.created_at)});}
const CONVERSATION_SELECT='SELECT CAST(c.id AS CHAR) AS conversation_id,c.tipo,CAST(c.creado_por_id AS CHAR) AS creator_id,c.participants,c.is_active,c.created_at FROM conversations c';
const legacyForUser=user=>[user,user,user];
async function conversationsForUser(conn,user,{lock=true}={}){const [rows]=await conn.query(CONVERSATION_SELECT+' LEFT JOIN aa_child_chat_conversations m ON m.conversation_id=c.id WHERE m.conversation_id IS NULL AND (JSON_CONTAINS(c.participants,JSON_QUOTE(?)) OR JSON_CONTAINS(c.participants,CAST(? AS JSON)) OR c.creado_por_id=?) ORDER BY c.id LIMIT 1001'+(lock?' FOR UPDATE':''),legacyForUser(id(user)));if(rows.length>1000)fail('CONTINUITY_BOUND_EXCEEDED');return rows;}
async function validateParentMetadata(conn,parent,therapist,{lock=true}={}){const [rows]=await conn.query('SELECT CAST(id AS CHAR) AS id,user_type,CAST(metadata AS CHAR) AS metadata FROM users WHERE id=?'+(lock?' FOR UPDATE':''),[id(parent)]);if(rows.length!==1||rows[0].user_type!=='parent'||id(rows[0].id)!==parent)fail();const m=parseMetadata(rows[0].metadata);if(Object.hasOwn(m,'assigned_therapist_id')&&(m.assigned_therapist_id===null||id(m.assigned_therapist_id)!==therapist))fail();return rows[0];}
async function messageMetadata(conn,c,parent,therapist){const [rows]=await conn.query('SELECT CAST(MAX(id) AS CHAR) AS max_message_id,COUNT(*) AS message_count,SUM(CASE WHEN remitente_id NOT IN (?,?) OR remitente_id IS NULL OR created_at IS NULL THEN 1 ELSE 0 END) AS invalid_message_count FROM messages WHERE conversation_id=?',[parent,therapist,c]);const r=rows[0];if(rows.length!==1||!Number.isSafeInteger(Number(r.message_count))||Number(r.message_count)<0||Number(r.invalid_message_count||0)!==0)fail();return r.max_message_id===null?null:id(r.max_message_id);}
// A later parent request is not a grant and must not revoke current continuity.
// Initial preparation still rejects every preexisting source. At runtime only a
// source whose immutable pair/ceiling exactly matches the approved anchor may
// coexist, and pending/denied requests must belong to that same original parent.
async function assertMatchingHistoryRequest(conn,a,{lock=true}={}){
 const [sources]=await conn.query('SELECT CAST(conversation_id AS CHAR) AS conversation_id,CAST(parent_id AS CHAR) AS parent_id,CAST(therapist_id AS CHAR) AS therapist_id,CAST(max_message_id AS CHAR) AS max_message_id,archived_at,disabled_at,provenance,verified_by,verified_at FROM aa_legacy_history_sources WHERE conversation_id=?'+(lock?' FOR UPDATE':''),[id(a.conversation_id)]);
 if(sources.length===0)return;const s=sources[0];
 if(sources.length!==1||id(s.conversation_id)!==id(a.conversation_id)||id(s.parent_id)!==id(a.parent_id)||id(s.therapist_id)!==id(a.therapist_id)||a.max_message_id===null||id(s.max_message_id)!==id(a.max_message_id)||s.archived_at!==null||s.disabled_at!==null||s.verified_by!==null||s.verified_at!==null||s.provenance!=='persisted-participants-current-roles')fail('CONTINUITY_HISTORY_CONFLICT');
 const [rows]=await conn.query("SELECT COUNT(*) AS request_count,SUM(CASE WHEN parent_id<>? OR parent_id IS NULL OR status NOT IN ('pending','denied') OR status IS NULL OR grant_until IS NOT NULL THEN 1 ELSE 0 END) AS invalid_request_count FROM aa_legacy_history_requests WHERE conversation_id=?",[id(a.parent_id),id(a.conversation_id)]);
 if(rows.length!==1||!Number.isSafeInteger(Number(rows[0].request_count))||Number(rows[0].request_count)<1||Number(rows[0].invalid_request_count)!==0)fail('CONTINUITY_HISTORY_CONFLICT');
}
const preparedOwners=new WeakMap();
async function prepareLegacyContinuity(conn,plan,{dryRun=false}={}){
 const lock=!dryRun;
 // Caller already holds ALL cohort parents → children → therapists and has
 // separately verified stopped writers. No actor/child lock is acquired late.
 if(!plan||!Array.isArray(plan.users)||!Array.isArray(plan.children))fail();
 const byParent=new Map(),byConversation=new Map(),parents=new Set();
 for(const child of plan.children){const p=id(child.parentId);if(parents.has(p))fail();parents.add(p);byParent.set(p,{childId:id(child.childId),parentId:p,therapistId:child.therapistId===null?null:id(child.therapistId)});}
 for(const user of plan.users){for(const c of await conversationsForUser(conn,id(user),{lock}))byConversation.set(id(c.conversation_id),c);}
 const selected=[];
 for(const row of byConversation.values()){
  const p=pair(row),candidates=p.filter(x=>byParent.has(x));if(candidates.length!==1)fail();
  const current=byParent.get(candidates[0]);if(current.therapistId===null||!p.includes(current.therapistId))fail();
  await validateParentMetadata(conn,current.parentId,current.therapistId,{lock:false});
  const [therapists]=await conn.query('SELECT CAST(id AS CHAR) AS id,user_type FROM users WHERE id=?',[current.therapistId]);if(therapists.length!==1||therapists[0].user_type!=='therapist'||id(therapists[0].id)!==current.therapistId)fail();
  const [children]=await conn.query('SELECT CAST(id AS CHAR) AS child_id,CAST(assigned_therapist_id AS CHAR) AS therapist_id FROM client_profiles WHERE user_id=? ORDER BY id',[current.parentId]);if(children.length!==1||id(children[0].child_id)!==current.childId||children[0].therapist_id===null||id(children[0].therapist_id)!==current.therapistId)fail();
  const conversationId=id(row.conversation_id);
  const [existing]=await conn.query('SELECT conversation_id FROM aa_legacy_chat_continuity_sources WHERE conversation_id=? OR parent_id=?'+(lock?' FOR UPDATE':''),[conversationId,current.parentId]);if(existing.length)fail('CONTINUITY_ALREADY_PREPARED');
  const [oldAnchor]=await conn.query('SELECT conversation_id FROM aa_legacy_chat_continuity WHERE conversation_id=? OR parent_id=?'+(lock?' FOR UPDATE':''),[conversationId,current.parentId]);if(oldAnchor.length)fail('CONTINUITY_OLD_ANCHOR_REQUIRES_REVIEW');
  const [history]=await conn.query('SELECT conversation_id FROM aa_legacy_history_sources WHERE conversation_id=?'+(lock?' FOR UPDATE':''),[conversationId]);if(history.length)fail();
  // Any earlier reassignment audit is conflicting/unknown provenance, including
  // a previous A→B→A cycle; no historical grant is reconstructed from current IDs.
  const [audit]=await conn.query('SELECT id FROM aa_therapist_assignment_audit WHERE child_id=? LIMIT 1',[current.childId]);if(audit.length)fail();
  selected.push({...current,conversationId,provenanceSha256:provenance(row,current.parentId,current.therapistId),maxMessageId:await messageMetadata(conn,conversationId,current.parentId,current.therapistId)});
 }
 selected.sort((a,b)=>BigInt(a.conversationId)<BigInt(b.conversationId)?-1:1);
 const metadataDigest=hash(selected);
 const value=Object.freeze({version:1,planDigest:digest(plan.digest),metadataDigest,summary:Object.freeze({eligiblePairs:selected.length,media:'authenticated-public-blob-continuity-or-unavailable',historicalChildAttribution:false}),candidates:Object.freeze(selected.map(Object.freeze)),decision:'exact-original-current-pair-only',execution:false});
 if(dryRun)return value;
 if(plan.continuityDigest!==undefined&&plan.continuityDigest!==metadataDigest)fail('CONTINUITY_METADATA_CHANGED');
 preparedOwners.set(value,{conn,planDigest:plan.digest,snapshot:hash(selected)});return value;
}
async function installLegacyContinuity(conn,{plan,epochs,prepared,releaseDigest}={}){
 const owner=preparedOwners.get(prepared);if(!owner||owner.conn!==conn||owner.planDigest!==plan?.digest||hash(prepared.candidates)!==owner.snapshot)fail('CONTINUITY_PREPARE_REQUIRED');digest(releaseDigest);
 for(const c of prepared.candidates){
  const e=epochs.filter(x=>x.childId===c.childId&&x.parentId===c.parentId&&x.therapistId===c.therapistId);if(e.length!==1)fail();const eid=epochId(e[0].epochId);
  const [heads]=await conn.query('SELECT e.id,CAST(e.child_id AS CHAR) AS child_id,CAST(e.parent_id AS CHAR) AS parent_id,CAST(e.therapist_id AS CHAR) AS therapist_id,e.archived_at FROM aa_chat_assignment_heads h JOIN aa_chat_assignment_epochs e ON e.id=h.epoch_id WHERE h.child_id=? FOR UPDATE',[c.childId]);const h=heads[0];if(heads.length!==1||h.id!==eid||h.archived_at!==null||id(h.child_id)!==c.childId||id(h.parent_id)!==c.parentId||id(h.therapist_id)!==c.therapistId)fail();
  const rows=await conversationsForUser(conn,c.parentId),expected=prepared.candidates.filter(x=>x.parentId===c.parentId).map(x=>x.conversationId),actual=rows.map(x=>id(x.conversation_id));if(hash(actual)!==hash(expected))fail('CONTINUITY_METADATA_CHANGED');const original=rows.find(x=>id(x.conversation_id)===c.conversationId);if(!original||provenance(original,c.parentId,c.therapistId)!==c.provenanceSha256||await messageMetadata(conn,c.conversationId,c.parentId,c.therapistId)!==c.maxMessageId)fail('CONTINUITY_METADATA_CHANGED');
  await conn.query('INSERT INTO aa_legacy_chat_continuity_sources (conversation_id,parent_id,therapist_id,anchor_child_id,anchor_epoch_id,max_message_id,provenance_sha256,release_digest) VALUES (?,?,?,?,?,?,?,?)',[c.conversationId,c.parentId,c.therapistId,c.childId,eid,c.maxMessageId,c.provenanceSha256,releaseDigest]);
 }
 preparedOwners.delete(prepared);return {count:prepared.candidates.length,commitRequired:true};
}
const ANCHOR_SELECT='SELECT CAST(conversation_id AS CHAR) AS conversation_id,CAST(parent_id AS CHAR) AS parent_id,CAST(therapist_id AS CHAR) AS therapist_id,CAST(anchor_child_id AS CHAR) AS anchor_child_id,anchor_epoch_id,CAST(max_message_id AS CHAR) AS max_message_id,provenance_sha256,release_digest FROM aa_legacy_chat_continuity_sources';
async function isLegacyContinuityRetired(conn,{conversationId,releaseDigest}={}){
 // READ ONLY, deliberately NO FOR UPDATE: safe under writer therapist mutex.
 // Retirement means old endpoints cannot write/read it. It is NOT a read grant.
 const [rows]=await conn.query(ANCHOR_SELECT+' WHERE conversation_id=?',[id(conversationId)]);if(rows.length!==1)return false;const a=rows[0];if(releaseDigest!==undefined&&a.release_digest!==digest(releaseDigest))return false;
 const [source]=await conn.query(CONVERSATION_SELECT+' WHERE c.id=?',[id(conversationId)]);
 if(source.length!==1)return false;
 try{await assertMatchingHistoryRequest(conn,a,{lock:false});if(provenance(source[0],id(a.parent_id),id(a.therapist_id))!==a.provenance_sha256)return false;epochId(a.anchor_epoch_id);id(a.anchor_child_id);digest(a.release_digest);}catch{return false;}
 const [epochs]=await conn.query('SELECT id,CAST(child_id AS CHAR) AS child_id,CAST(parent_id AS CHAR) AS parent_id,CAST(therapist_id AS CHAR) AS therapist_id FROM aa_chat_assignment_epochs WHERE id=?',[a.anchor_epoch_id]);const e=epochs[0];return epochs.length===1&&e.id===a.anchor_epoch_id&&e.child_id===a.anchor_child_id&&e.parent_id===a.parent_id&&e.therapist_id===a.therapist_id;
}
module.exports={assertMatchingHistoryRequest,messageMetadata,prepareLegacyContinuity,installLegacyContinuity,isLegacyContinuityRetired,ANCHOR_SELECT,CONVERSATION_SELECT,conversationsForUser,validateParentMetadata,provenance,id,active,timestamp,fail};
// Assignment-change hook only. The initial bootstrap never calls this after
// installing anchors; no archived anchor means no mutation. Original participants
// and ownership must still match, and no unknown status is coerced to inactive.
async function archiveRevokedLegacyContinuity(conn,{childId}={}){
 const [anchors]=await conn.query(ANCHOR_SELECT+' WHERE anchor_child_id=? ORDER BY aa_legacy_chat_continuity_sources.conversation_id LIMIT 1001 FOR UPDATE',[id(childId)]);if(anchors.length>1000)fail('CONTINUITY_BOUND_EXCEEDED');let archived=0;
 for(const a of anchors){
  const [epochs]=await conn.query('SELECT id,CAST(child_id AS CHAR) AS child_id,CAST(parent_id AS CHAR) AS parent_id,CAST(therapist_id AS CHAR) AS therapist_id,archived_at FROM aa_chat_assignment_epochs WHERE id=? FOR UPDATE',[epochId(a.anchor_epoch_id)]);const e=epochs[0];if(epochs.length!==1||id(e.child_id)!==id(childId)||id(e.parent_id)!==id(a.parent_id)||id(e.therapist_id)!==id(a.therapist_id))fail();if(e.archived_at===null)continue;
  const [heads]=await conn.query('SELECT epoch_id FROM aa_chat_assignment_heads WHERE child_id=? FOR UPDATE',[id(childId)]);if(heads.length!==1||heads[0].epoch_id===a.anchor_epoch_id)fail('CONTINUITY_HEAD_CONFLICT');
  const [children]=await conn.query('SELECT CAST(user_id AS CHAR) AS parent_id FROM client_profiles WHERE id=? FOR UPDATE',[id(childId)]);if(children.length!==1||id(children[0].parent_id)!==id(a.parent_id))fail('CONTINUITY_OWNERSHIP_CHANGED');
  const [sources]=await conn.query(CONVERSATION_SELECT+' WHERE c.id=? FOR UPDATE',[id(a.conversation_id)]);if(sources.length!==1||![0,'0',1,'1'].includes(sources[0].is_active)||provenance({...sources[0],is_active:1},a.parent_id,a.therapist_id)!==a.provenance_sha256)fail('CONTINUITY_METADATA_CHANGED');
  if(!active(sources[0].is_active))continue;
  await assertMatchingHistoryRequest(conn,a);
  const [updated]=await conn.query('UPDATE conversations SET is_active=0 WHERE id=? AND is_active=1',[id(a.conversation_id)]);if(updated.affectedRows!==1)fail('CONTINUITY_ARCHIVE_CONFLICT');archived++;
 }
 return {archived};
}
module.exports.archiveRevokedLegacyContinuity=archiveRevokedLegacyContinuity;
