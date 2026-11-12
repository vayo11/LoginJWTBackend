'use strict';
// PREPARATION ONLY: importing performs no IO. Explicit transaction executor is
// supplied by an approved migration runner; never invoked by application startup.
const {createHash}=require('node:crypto');
const continuity=require('../staged-legacy-continuity/metadata.cjs');
const fail=code=>{throw Object.assign(Error(code),{code,status:503});};
const id=x=>{x=String(x);if(!/^[1-9]\d{0,9}$/.test(x)||BigInt(x)>2147483647n)fail('COHORT_INVALID_ID');return x;};
const sorted=xs=>[...new Set(xs.map(id))].sort((a,b)=>BigInt(a)<BigInt(b)?-1:1);
const placeholders=xs=>xs.map(()=>'?').join(',');
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const CHILD_SELECT='SELECT CAST(id AS CHAR) AS childId,CAST(user_id AS CHAR) AS parentId,CAST(assigned_therapist_id AS CHAR) AS therapistId FROM client_profiles';
function normalized(rows){return rows.map(r=>({childId:id(r.childId),parentId:id(r.parentId),therapistId:r.therapistId===null?null:id(r.therapistId)})).sort((a,b)=>BigInt(a.childId)<BigInt(b.childId)?-1:1);}
async function discover(conn,{parentIds,therapistIds=[]}){
 const parents=sorted(parentIds),therapists=sorted(therapistIds);if(parents.length+therapists.length>1000)fail('COHORT_BOUND_EXCEEDED');
 if(!parents.length&&!therapists.length)return {parents:[],therapists:[],users:[],children:[]};
 const [seed]=parents.length?await conn.query(CHILD_SELECT+' WHERE user_id IN ('+placeholders(parents)+') ORDER BY id',parents):[[]];
 const allTherapists=sorted([...therapists,...seed.map(r=>r.therapistId).filter(x=>x!==null)]);
 const args=[...parents,...allTherapists];
 const [rows]=await conn.query(CHILD_SELECT+' WHERE '+[parents.length?'user_id IN ('+placeholders(parents)+')':null,allTherapists.length?'assigned_therapist_id IN ('+placeholders(allTherapists)+')':null].filter(Boolean).join(' OR ')+' ORDER BY id LIMIT 1001',args);
 if(rows.length>1000)fail('COHORT_BOUND_EXCEEDED');const children=normalized(rows),allParents=sorted([...parents,...children.map(r=>r.parentId)]);
 if(new Set(children.map(r=>r.parentId)).size!==children.length)fail('COHORT_PHASE1_SINGLE_CHILD_REQUIRED');
 // Every therapist neighborhood is included, including empty candidate therapists.
 return {parents:allParents,therapists:allTherapists,users:sorted([...allParents,...allTherapists]),children};
}
async function planCohort(conn,input,{forReadiness=false}={}){
 const closure=await discover(conn,input),base={version:1,...closure,digest:hash(closure),execution:false};
 if(forReadiness)return base;
 const legacy=await continuity.prepareLegacyContinuity(conn,base,{dryRun:true});
 return Object.freeze({...base,continuityDigest:legacy.metadataDigest,approvalDigest:hash({closureDigest:base.digest,continuityDigest:legacy.metadataDigest}),continuitySummary:legacy.summary,changes:{newEmptyEpochs:closure.children.length,legacy:'exact-original-current-pair-continuity-only; review-on-ambiguity; no-child-inference-no-copy',meetings:'current-parent-current-therapist-future-only; old-therapist pending review; no notes transfer'}});
}
// All-family preparation avoids a second legacy financial writer branch.
async function planAllFamilies(conn,{forReadiness=false}={}){
 const [rows]=await conn.query(CHILD_SELECT+' ORDER BY id LIMIT 1001');
 if(rows.length>1000)fail('ALL_FAMILY_BOUND_EXCEEDED_REVIEW_BATCH_STRATEGY');
 const [therapists]=forReadiness?[sorted(rows.map(r=>r.therapistId).filter(x=>x!==null)).map(id=>({id}))]:await conn.query("SELECT CAST(id AS CHAR) AS id FROM users WHERE user_type='therapist' AND status='active' AND is_verified=1 ORDER BY id LIMIT 1001");
 if(therapists.length>1000)fail('ALL_FAMILY_BOUND_EXCEEDED_REVIEW_BATCH_STRATEGY');
 const p=await planCohort(conn,{parentIds:sorted(rows.map(r=>r.parentId)),therapistIds:therapists.map(r=>r.id)},{forReadiness});
 if(hash(normalized(rows))!==hash(p.children))fail('ALL_FAMILY_COVERAGE_CHANGED');
 return Object.freeze({...p,allFamilies:true,coverageDigest:hash(normalized(rows)),counts:{parents:p.parents.length,children:p.children.length,therapists:p.therapists.length}});
}
async function assertGlobalCohortReady(conn,{releaseDigest}={}){
 if(!/^[0-9a-f]{64}$/.test(releaseDigest))return false;
 const p=await planAllFamilies(conn,{forReadiness:true});await lockPlan(conn,p);if(!p.users.length)return true;
 for(const c of p.children)if(!await assertCohortReady(conn,{...c,targetTherapistId:c.therapistId,releaseDigest}))return false;
 const [members]=await conn.query('SELECT CAST(user_id AS CHAR) AS userId,state,release_digest FROM aa_phase1_cohort_members WHERE user_id IN ('+placeholders(p.users)+') FOR UPDATE',p.users);
 return members.length===p.users.length&&members.every(m=>m.state==='ready'&&m.release_digest===releaseDigest);
}
async function verifyGlobalCoverage(pool,releaseDigest){
 const tx=require('../staged-write/assignmentTransaction.js'),conn=await pool.getConnection();
 try{await tx.beginAssignmentTransaction(conn);if(!await assertGlobalCohortReady(conn,{releaseDigest}))fail('GLOBAL_CUTOVER_INCOMPLETE');return true;}
 finally{try{await tx.rollbackAssignmentTransaction(conn);}finally{tx.releaseAssignmentConnection(conn);}}
}

async function lockPlan(conn,plan){
 const [parents]=plan.parents.length?await conn.query('SELECT CAST(id AS CHAR) AS id,user_type,status,is_verified FROM users WHERE id IN ('+placeholders(plan.parents)+') ORDER BY id FOR UPDATE',plan.parents):[[]];
 const users=[...parents];
 if(parents.length!==plan.parents.length||users.some(u=>(plan.parents.includes(id(u.id))?u.user_type!=='parent':u.user_type!=='therapist')))fail('COHORT_ACCOUNT_NOT_ELIGIBLE');
 if(plan.children.length)await conn.query(CHILD_SELECT+' WHERE id IN ('+placeholders(plan.children)+') ORDER BY id FOR UPDATE',plan.children.map(x=>x.childId));
 if(plan.therapists.length){const [therapists]=await conn.query('SELECT CAST(id AS CHAR) AS id,user_type,status,is_verified FROM users WHERE id IN ('+placeholders(plan.therapists)+') ORDER BY id FOR UPDATE',plan.therapists);if(therapists.length!==plan.therapists.length||therapists.some(u=>u.user_type!=='therapist'))fail('COHORT_ACCOUNT_NOT_ELIGIBLE');}
 const current=await discover(conn,{parentIds:plan.parents,therapistIds:plan.therapists});if(hash(current)!==plan.digest)fail('COHORT_CLOSURE_CHANGED');
}
async function assertCohortReady(conn,input){
 if(input.nonlockingNeighborhood===true){const active=conn;conn={query:(sql,params)=>active.query(sql.startsWith('SELECT ')?sql.replace(/ FOR UPDATE$/,''):sql,params)};}
 // A zero-child paid flow creates no assignment and does not manufacture a cohort.
 if(input.noAssignment===true&&input.childId===null&&input.targetTherapistId===null)return true;
 const parent=id(input.parentId),therapists=sorted([input.therapistId,input.targetTherapistId].filter(x=>x!==null&&x!==undefined));
 const closure=await discover(conn,{parentIds:[parent],therapistIds:therapists});
 let [members]=await conn.query('SELECT CAST(user_id AS CHAR) AS userId,state,release_digest FROM aa_phase1_cohort_members WHERE user_id IN ('+placeholders(closure.users)+') FOR UPDATE',closure.users);
 if(input.newChild===true&&input.releaseDigest&&closure.children.some(c=>c.childId===String(input.childId)&&c.parentId===parent)&&!members.some(m=>m.userId===parent)){
  // Native first profile only: parent/child are already writer-locked. Never
  // enroll an existing legacy child or a target with an incomplete neighborhood.
  if(members.length!==closure.users.length-1||members.some(m=>m.state!=='ready'||m.release_digest!==input.releaseDigest))return false;
  const [prior]=await conn.query('SELECT id FROM aa_chat_assignment_epochs WHERE parent_id=? LIMIT 1 FOR UPDATE',[parent]);if(prior.length)return false;
  const [legacy]=await conn.query("SELECT id FROM conversations WHERE JSON_CONTAINS(participants,JSON_QUOTE(?)) OR JSON_CONTAINS(participants,CAST(? AS JSON)) LIMIT 1 FOR UPDATE",[parent,parent]);if(legacy.length)return false;
  await conn.query("INSERT INTO aa_phase1_cohort_members(user_id,state,release_digest) VALUES (?,'ready',?)",[parent,input.releaseDigest]);members.push({userId:parent,state:'ready',release_digest:input.releaseDigest});
 }
 if(members.length!==closure.users.length||members.some(m=>m.state!=='ready'||!/^[0-9a-f]{64}$/.test(m.release_digest)||(input.releaseDigest&&m.release_digest!==input.releaseDigest)))return false;
 for(const c of closure.children){
  const [rows]=await conn.query('SELECT e.id,CAST(e.child_id AS CHAR) AS childId,CAST(e.parent_id AS CHAR) AS parentId,CAST(e.therapist_id AS CHAR) AS therapistId,e.archived_at,m.conversation_id,v.is_active FROM aa_chat_assignment_heads h JOIN aa_chat_assignment_epochs e ON e.id=h.epoch_id LEFT JOIN aa_child_chat_conversations m ON m.epoch_id=e.id LEFT JOIN conversations v ON v.id=m.conversation_id WHERE h.child_id=? FOR UPDATE',[c.childId]);
  if(input.newChild===true&&c.childId===String(input.childId)&&rows.length===0)continue;
  const r=rows[0];if(rows.length!==1||r.childId!==c.childId||r.parentId!==c.parentId||r.therapistId!==c.therapistId||r.archived_at!==null||(c.therapistId===null?r.conversation_id!==null:(!r.conversation_id||Number(r.is_active)!==1)))return false;
 }
 // Both JSON numeric and string representations are checked. No transcript read.
 for(const user of closure.users){const [legacy]=await conn.query("SELECT c.id FROM conversations c LEFT JOIN aa_child_chat_conversations m ON m.conversation_id=c.id WHERE m.conversation_id IS NULL AND c.is_active=1 AND (JSON_CONTAINS(c.participants,JSON_QUOTE(?)) OR JSON_CONTAINS(c.participants,CAST(? AS JSON))) LIMIT 1001 FOR UPDATE",[user,user]);if(legacy.length>1000)return false;for(const row of legacy)if(!await continuity.isLegacyContinuityRetired(conn,{conversationId:row.id,releaseDigest:input.releaseDigest}))return false;}
 return true;
}
async function enrollCleanTarget(conn,{targetTherapistId,releaseDigest}){
 const tx=require('../staged-write/assignmentTransaction.js'),target=id(targetTherapistId);
 tx.requireAssignmentTransaction(conn,tx.currentAssignmentTransaction(conn));tx.assertTherapistMutexes(conn,[target]);
 if(!/^[0-9a-f]{64}$/.test(releaseDigest))return false;
 const [members]=await conn.query('SELECT CAST(user_id AS CHAR) AS userId,state,release_digest FROM aa_phase1_cohort_members WHERE user_id IN (?)',[target]);
 const [users]=await conn.query('SELECT CAST(id AS CHAR) AS id,user_type,status,is_verified FROM users WHERE id=?',[target]);
 if(users.length!==1||users[0].id!==target||users[0].user_type!=='therapist'||users[0].status!=='active'||![1,'1'].includes(users[0].is_verified))return false;
 if(members.length)return members.length===1&&members[0].userId===target&&members[0].state==='ready'&&members[0].release_digest===releaseDigest;
 // Fresh RC metadata reads only, under the already-held target mutex. Never
 // acquire another family's child/conversation locks. A marker is NOT access.
 const checks=[
 ['SELECT id FROM client_profiles WHERE assigned_therapist_id=? LIMIT 1',[target]],
 ['SELECT id FROM aa_chat_assignment_epochs WHERE therapist_id=? OR parent_id=? LIMIT 1',[target,target]],
 ['SELECT h.child_id FROM aa_chat_assignment_heads h LEFT JOIN aa_chat_assignment_epochs e ON e.id=h.epoch_id WHERE e.id IS NULL LIMIT 1',[]],
 ["SELECT id FROM conversations WHERE JSON_CONTAINS(participants,JSON_QUOTE(?)) OR JSON_CONTAINS(participants,CAST(? AS JSON)) OR creado_por_id=? LIMIT 1",[target,target,target]],
 ['SELECT id FROM messages WHERE remitente_id=? LIMIT 1',[target]],
 ['SELECT conversation_id FROM aa_legacy_chat_continuity WHERE therapist_id=? OR parent_id=? LIMIT 1',[target,target]],
 ['SELECT conversation_id FROM aa_legacy_chat_continuity_sources WHERE therapist_id=? OR parent_id=? LIMIT 1',[target,target]],
 ['SELECT conversation_id FROM aa_legacy_history_sources WHERE therapist_id=? OR parent_id=? LIMIT 1',[target,target]],
 ['SELECT id FROM aa_phase1_assignment_audit WHERE previous_therapist_id=? OR new_therapist_id=? LIMIT 1',[target,target]],
 ['SELECT id FROM aa_therapist_assignment_audit WHERE previous_therapist_id=? OR new_therapist_id=? LIMIT 1',[target,target]],
 ['SELECT id FROM meetings WHERE therapist_id=? LIMIT 1',[target]],
 ['SELECT meeting_id FROM aa_scoped_meeting_bindings WHERE therapist_id=? LIMIT 1',[target]],
 ['SELECT id FROM aa_scoped_call_sessions WHERE caller_id=? OR callee_id=? LIMIT 1',[target,target]],
 ['SELECT user_id FROM aa_scoped_call_slots WHERE user_id=? LIMIT 1',[target]]
 ];
 for(const [sql,params]of checks){const [rows]=await conn.query(sql,params);if(rows.length)return false;}
 const [insert]=await conn.query("INSERT INTO aa_phase1_cohort_members(user_id,state,release_digest) VALUES (?,'ready',?)",[target,releaseDigest]);
 return insert.affectedRows===1;
}
async function assertRuntimeCohortReady(conn,input){
 const tx=require('../staged-write/assignmentTransaction.js');
 if(input.operation!=='read'){
  tx.requireAssignmentTransaction(conn,tx.currentAssignmentTransaction(conn));
  if(['write','commit'].includes(input.operation))tx.assertTherapistMutexes(conn,[input.therapistId,input.targetTherapistId].filter(x=>x!==undefined));
  if(input.operation==='write'&&input.targetTherapistId!==null&&input.targetTherapistId!==undefined&&!await enrollCleanTarget(conn,input))return false;
 }
 // Capture/profile_bound are provisional parent/owned-child admission checks.
 // The protocol rechecks write and commit under its sorted therapist mutex set.
 // Never acquire a foreign family's child/head/member lock under that mutex.
 return assertCohortReady(conn,{...input,nonlockingNeighborhood:true});
}
function createCohortBootstrap({core,releaseDigest,verifyPrerequisites}={}){
 if(typeof core?.rotateAssignmentEpoch!=='function'||typeof verifyPrerequisites!=='function'||!/^[0-9a-f]{64}$/.test(releaseDigest))throw Error('COHORT_BOOTSTRAP_DEPENDENCIES_REQUIRED');
 return async function bootstrap(conn,plan,{explicitOptIn=false,approvedPlanDigest}={}){
  if(explicitOptIn!==true||approvedPlanDigest!==plan?.approvalDigest||plan?.approvalDigest!==hash({closureDigest:plan.digest,continuityDigest:plan.continuityDigest})||plan?.version!==1||plan.execution!==false)fail('COHORT_EXPLICIT_PLAN_APPROVAL_REQUIRED');
  const shape={parents:plan.parents,therapists:plan.therapists,users:plan.users,children:plan.children};if(hash(shape)!==plan.digest)fail('COHORT_PLAN_TAMPERED');
  const prerequisites=await verifyPrerequisites(conn,{releaseDigest,allFamilies:plan.allFamilies===true});
  if(plan.allFamilies===true?!(prerequisites?.allWritersStopped===true&&prerequisites?.schemaVerified===true&&prerequisites?.releaseVerified===true&&prerequisites?.rollbackBackupVerified===true):prerequisites!==true)fail('COHORT_PREREQUISITES_UNVERIFIED');
  await lockPlan(conn,plan);
  if(plan.allFamilies===true){const [all]=await conn.query(CHILD_SELECT+' ORDER BY id LIMIT 1001');if(hash(normalized(all))!==plan.coverageDigest)fail('ALL_FAMILY_COVERAGE_CHANGED');}
  for(const user of plan.users){const [existing]=await conn.query('SELECT user_id FROM aa_phase1_cohort_members WHERE user_id=? FOR UPDATE',[user]);if(existing.length)fail('COHORT_ALREADY_STARTED');}
  // Must start from a clean legacy cohort, never repair partial mappings implicitly.
  for(const c of plan.children){const [epochs]=await conn.query('SELECT id FROM aa_chat_assignment_epochs WHERE child_id=? LIMIT 1 FOR UPDATE',[c.childId]);const [heads]=await conn.query('SELECT epoch_id FROM aa_chat_assignment_heads WHERE child_id=? FOR UPDATE',[c.childId]);if(epochs.length||heads.length)fail('COHORT_PARTIAL_BOOTSTRAP_REQUIRES_REVIEW');}
  const prepared=await continuity.prepareLegacyContinuity(conn,plan);if(prepared.metadataDigest!==plan.continuityDigest)fail('CONTINUITY_METADATA_CHANGED');
  for(const user of plan.users)await conn.query("INSERT INTO aa_phase1_cohort_members(user_id,state,release_digest) VALUES (?,'preparing',?)",[user,releaseDigest]);
  const epochs=[];for(const c of plan.children)epochs.push({...c,...await core.rotateAssignmentEpoch(conn,{childId:c.childId,parentId:c.parentId,previousTherapistId:c.therapistId,therapistId:c.therapistId,bootstrap:true})});
  await continuity.installLegacyContinuity(conn,{plan,epochs,prepared,releaseDigest});
  // Existing meeting API performs approved current-appointment reconciliation on
  // first scoped read; do not copy notes, links or infer old-therapist ownership here.
  if(plan.users.length)await conn.query("UPDATE aa_phase1_cohort_members SET state='ready' WHERE user_id IN ("+placeholders(plan.users)+") AND release_digest=?",[...plan.users,releaseDigest]);
  for(const c of epochs)if(!await assertCohortReady(conn,{...c,targetTherapistId:c.therapistId}))fail('COHORT_POSTCHECK_FAILED');
  return {digest:plan.digest,releaseDigest,epochs,commitRequired:true};
 };
}
// Transaction wrapper is opt-in too. Unknown commit outcome is never retried.
async function executeApprovedBootstrap({pool,bootstrap,plan,approval}){const conn=await pool.getConnection();let committing=false,discard=false;try{await conn.beginTransaction();const result=await bootstrap(conn,plan,approval);committing=true;await conn.commit();return {...result,commitRequired:false};}catch(e){if(committing){discard=true;fail('COHORT_COMMIT_OUTCOME_UNKNOWN');}try{await conn.rollback();}catch{discard=true;}throw e;}finally{if(discard)conn.destroy();else conn.release();}}
module.exports={discover,planCohort,planAllFamilies,assertGlobalCohortReady,verifyGlobalCoverage,assertCohortReady,assertRuntimeCohortReady,enrollCleanTarget,createCohortBootstrap,executeApprovedBootstrap};
