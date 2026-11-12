'use strict';
// STAGED ONLY. Caller MUST use one active transaction on this connection and
// retain its locks through assignment UPDATE + commit/rollback. Does not write.
// An opaque RC transaction token is mandatory; old two-argument callers fail closed.
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const fail = (code, status = 409) => { throw Object.assign(new Error(code), { code, status }); };
function id(value) {
  const s = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : value;
  if (typeof s !== 'string' || !/^[1-9]\d{0,19}$/.test(s) || s.length === 20 && s > '18446744073709551615') fail('ASSIGNMENT_INVALID_ID', 400);
  return s;
}
function capacityPolicy(raw) {
  let meta = raw;
  if (typeof raw === 'string') { try { meta = JSON.parse(raw); } catch { fail('ASSIGNMENT_INVALID_METADATA'); } }
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) fail('ASSIGNMENT_INVALID_METADATA');
  // Operational availability is distinct from users.status. Only native boolean
  // values are accepted when present; absent is the legacy available default.
  if (own(meta, 'is_active')) {
    if ([false, 0, 'false', '0'].includes(meta.is_active)) fail('ASSIGNMENT_THERAPIST_UNAVAILABLE');
    if (meta.is_active !== true) fail('ASSIGNMENT_INVALID_AVAILABILITY');
  }
  if (!own(meta, 'max_patients')) return 20;
  const value = meta.max_patients;
  const parsed = value;
  if (typeof parsed !== 'number' || !Number.isSafeInteger(parsed) || parsed < 0) fail('ASSIGNMENT_INVALID_CAPACITY');
  return parsed;
}
const {requireAssignmentTransaction,lockAssignmentTherapists}=require('../../../../staged-write/assignmentTransaction.js');
async function guardTherapistAssignment(conn, { childId, therapistId }, transaction) {
  const child=id(childId),target=id(therapistId);
  requireAssignmentTransaction(conn,transaction);
  // Discover without locking, then stabilize only this family in canonical order.
  const [found]=await conn.query('SELECT CAST(user_id AS CHAR) AS parentUserId FROM client_profiles WHERE id = ?',[child]);
  if(!Array.isArray(found)||found.length!==1)fail('ASSIGNMENT_CHILD_NOT_FOUND',404);
  const parent=id(found[0].parentUserId);
  const [parents]=await conn.query('SELECT CAST(id AS CHAR) AS id,user_type FROM users WHERE id = ? FOR UPDATE',[parent]);
  if(!Array.isArray(parents)||parents.length!==1||id(parents[0].id)!==parent||parents[0].user_type!=='parent')fail('ASSIGNMENT_PARENT_UNAVAILABLE');
  const [owned]=await conn.query('SELECT CAST(id AS CHAR) AS id,CAST(user_id AS CHAR) AS user_id,CAST(assigned_therapist_id AS CHAR) AS assigned_therapist_id FROM client_profiles WHERE user_id = ? ORDER BY id FOR UPDATE',[parent]);
  if(!Array.isArray(owned)||new Set(owned.map(r=>id(r.id))).size!==owned.length||owned.some(r=>id(r.user_id)!==parent))fail('ASSIGNMENT_INVALID_CAPACITY_STATE');
  const row=owned.find(r=>id(r.id)===child);if(!row)fail('ASSIGNMENT_CHILD_NOT_FOUND',404);
  const current=row.assigned_therapist_id===null?null:id(row.assigned_therapist_id);
  // Old and target mutexes are acquired together in numeric order. No foreign
  // child locks: a chat transaction may hold its own child while waiting here.
  const therapists=await lockAssignmentTherapists(conn,transaction,[current,target]);
  const therapist=therapists.find(r=>id(r.id)===target);
  if(!therapist||therapist.user_type!=='therapist'||therapist.status!=='active')fail('ASSIGNMENT_THERAPIST_UNAVAILABLE');
  const capacity=capacityPolicy(therapist.metadata);
  // Fresh RC statement snapshot while every admission writer holds the same
  // target mutex. This is deliberately NOT a locking cross-family child sweep.
  const [counts]=await conn.query('SELECT COUNT(*) AS used FROM client_profiles WHERE assigned_therapist_id = ? AND id <> ?',[target,child]);
  const value=counts?.[0]?.used,used=typeof value==='string'&&/^\d+$/.test(value)?Number(value):value;
  if(counts.length!==1||!Number.isSafeInteger(used)||used<0)fail('ASSIGNMENT_INVALID_CAPACITY_STATE');
  const changed=current!==target;if(changed&&used>=capacity)fail('ASSIGNMENT_CAPACITY_FULL');
  return {changed,currentTherapistId:current,parentUserId:parent,capacity,used};
}
module.exports = { guardTherapistAssignment, capacityPolicy };
