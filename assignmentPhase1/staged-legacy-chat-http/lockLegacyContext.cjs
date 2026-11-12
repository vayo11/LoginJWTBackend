'use strict';
// Source-only canonical local prelock. Global writer/API order still needs integration.
const id=v=>{const s=String(v||'');if(!/^[1-9]\d{0,19}$/.test(s))throw Object.assign(Error('INVALID_ID'),{status:400});return s;};
const fail=code=>{throw Object.assign(Error(code),{code,status:409});};
const sorted=set=>[...set].sort((a,b)=>BigInt(a)<BigInt(b)?-1:BigInt(a)>BigInt(b)?1:0);
const members=row=>{let value;try{value=typeof row.participants==='string'?JSON.parse(row.participants):row.participants;}catch{}if(!Array.isArray(value)||value.length!==2||new Set(value.map(id)).size!==2)fail('LEGACY_PARTICIPANTS_INVALID');return value.map(id);};
async function lockLegacyContext(conn,{claims,conversationId,partnerId}){
 const actor=id(claims?.id),userIds=new Set([actor]),conversationIds=new Set();if(partnerId)userIds.add(id(partnerId));
 if(conversationId){const [rows]=await conn.query('SELECT id,participants FROM conversations WHERE id=?',[id(conversationId)]);if(rows.length!==1)fail('LEGACY_CONVERSATION_NOT_FOUND');for(const user of members(rows[0]))userIds.add(user);conversationIds.add(id(conversationId));}
 const initial=sorted(userIds),marks=initial.map(()=>'?').join(',');
 const [children]=await conn.query(`SELECT CAST(id AS CHAR) AS id,CAST(user_id AS CHAR) AS parent_id,CAST(assigned_therapist_id AS CHAR) AS therapist_id FROM client_profiles WHERE user_id IN (${marks}) OR assigned_therapist_id IN (${marks}) ORDER BY id LIMIT 1001`,[...initial,...initial]);if(children.length>1000)fail('LEGACY_COLLECTION_LIMIT');
 const familyIds=new Set([actor]);for(const c of children){userIds.add(id(c.parent_id));familyIds.add(id(c.parent_id));if(c.therapist_id!==null)userIds.add(id(c.therapist_id));}
 // Actual legacy collections can read old conversations via a currently assigned parent.
 // Discover ALL such participant IDs before taking any user/child lock.
 for(const user of sorted(familyIds)){const [rows]=await conn.query("SELECT id,participants FROM conversations WHERE tipo='individual' AND is_active=1 AND JSON_LENGTH(participants)=2 AND (JSON_CONTAINS(participants,JSON_ARRAY(CAST(? AS UNSIGNED))) OR JSON_CONTAINS(participants,JSON_ARRAY(CAST(? AS CHAR)))) ORDER BY id LIMIT 1001",[user,user]);if(rows.length>1000)fail('LEGACY_COLLECTION_LIMIT');for(const row of rows){conversationIds.add(id(row.id));for(const u of members(row))userIds.add(u);}if(conversationIds.size>1000||userIds.size>2000)fail('LEGACY_COLLECTION_LIMIT');}
 const roles=new Map();for(const user of sorted(userIds)){const [rows]=await conn.query('SELECT id,user_type FROM users WHERE id=?',[user]);if(rows.length!==1)fail('LEGACY_ACCOUNT_CHANGED');roles.set(user,rows[0].user_type);}
 const lockUser=async user=>{const [rows]=await conn.query('SELECT id,user_type,status,is_verified FROM users WHERE id=? FOR UPDATE',[user]);if(rows.length!==1||rows[0].user_type!==roles.get(user))fail('LEGACY_ACCOUNT_CHANGED');if(user===actor&&(rows[0].status!=='active'||Number(rows[0].is_verified)!==1))fail('LEGACY_ACTOR_FORBIDDEN');};
 for(const user of sorted(userIds))if(roles.get(user)==='parent')await lockUser(user);
 for(const old of [...children].sort((a,b)=>BigInt(a.id)<BigInt(b.id)?-1:1)){const [rows]=await conn.query('SELECT CAST(id AS CHAR) AS id,CAST(user_id AS CHAR) AS parent_id,CAST(assigned_therapist_id AS CHAR) AS therapist_id FROM client_profiles WHERE id=? FOR UPDATE',[old.id]);const r=rows[0];if(rows.length!==1||String(r.parent_id)!==String(old.parent_id)||String(r.therapist_id)!==String(old.therapist_id))fail('LEGACY_CONTEXT_CHANGED');}
 for(const user of sorted(userIds))if(roles.get(user)!=='parent')await lockUser(user);
 return {role:roles.get(actor),userIds,conversationIds};
}
module.exports={lockLegacyContext};
