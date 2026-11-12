'use strict';
// One-shot transaction isolation, never SET SESSION or caller-supplied flags.
// This private registry is the only authority for the capacity RC contract.
const active=new WeakMap(),discarded=new WeakSet();
const fail=(code,status=503)=>Object.assign(new Error(code),{code,status});
const id=value=>{const s=typeof value==='number'&&Number.isSafeInteger(value)?String(value):value;if(typeof s!=='string'||!/^[1-9]\d{0,19}$/.test(s)||BigInt(s)>18446744073709551615n)throw fail('ASSIGNMENT_INVALID_ID',400);return s;};
function discardAssignmentTransaction(conn){if(!conn||discarded.has(conn))return;discarded.add(conn);active.delete(conn);try{conn.destroy();}catch{}}
function currentAssignmentTransaction(conn){return active.get(conn)?.token;}
function requireAssignmentTransaction(conn,token){const state=active.get(conn);if(!state||state.token!==token||discarded.has(conn))throw fail('ASSIGNMENT_RC_TRANSACTION_REQUIRED');return token;}
async function beginAssignmentTransaction(conn){
 if(!conn||discarded.has(conn))throw fail('ASSIGNMENT_CONNECTION_DISCARDED');
 if(active.has(conn))throw fail('ASSIGNMENT_TRANSACTION_ALREADY_ACTIVE');
 try{await conn.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED');await conn.beginTransaction();}
 catch{discardAssignmentTransaction(conn);throw fail('ASSIGNMENT_TRANSACTION_START_UNCERTAIN');}
 const token=Object.freeze({});active.set(conn,{token,therapists:new Set()});return token;
}
async function lockAssignmentTherapists(conn,token,values){
 requireAssignmentTransaction(conn,token);const state=active.get(conn),ids=[...new Set(values.filter(x=>x!==null).map(id))].sort((a,b)=>BigInt(a)<BigInt(b)?-1:1);
 const newIds=ids.filter(x=>!state.therapists.has(x)),held=[...state.therapists];
 if(newIds.length&&held.some(old=>BigInt(old)>BigInt(newIds[0])))throw fail('ASSIGNMENT_LOCK_ORDER_INVALID',409);
 if(!ids.length)return [];
 const [rows]=await conn.query('SELECT CAST(id AS CHAR) AS id,user_type,status,metadata FROM users WHERE id IN ('+ids.map(()=>'?').join(',')+') ORDER BY id FOR UPDATE',ids);
 if(!Array.isArray(rows)||rows.length!==ids.length||rows.some((r,i)=>id(r.id)!==ids[i]))throw fail('ASSIGNMENT_THERAPIST_UNAVAILABLE',409);
 for(const value of ids)state.therapists.add(value);return rows;
}
function assertTherapistMutexes(conn,values){const token=currentAssignmentTransaction(conn);requireAssignmentTransaction(conn,token);const held=active.get(conn).therapists;if(values.filter(x=>x!==null).some(value=>!held.has(id(value))))throw fail('ASSIGNMENT_THERAPIST_MUTEX_REQUIRED');return true;}
async function commitAssignmentTransaction(conn,token){requireAssignmentTransaction(conn,token);try{await conn.commit();active.delete(conn);}catch{discardAssignmentTransaction(conn);throw fail('ASSIGNMENT_OUTCOME_UNCERTAIN');}}
async function rollbackAssignmentTransaction(conn){if(!conn||discarded.has(conn))return;try{await conn.rollback();active.delete(conn);}catch{discardAssignmentTransaction(conn);throw fail('ASSIGNMENT_ROLLBACK_UNCERTAIN');}}
function releaseAssignmentConnection(conn){if(!conn||discarded.has(conn))return;if(active.has(conn)){discardAssignmentTransaction(conn);return;}conn.release();}
function isAssignmentConnectionDiscarded(conn){return discarded.has(conn);}
module.exports={beginAssignmentTransaction,currentAssignmentTransaction,requireAssignmentTransaction,lockAssignmentTherapists,assertTherapistMutexes,commitAssignmentTransaction,rollbackAssignmentTransaction,releaseAssignmentConnection,discardAssignmentTransaction,isAssignmentConnectionDiscarded};
