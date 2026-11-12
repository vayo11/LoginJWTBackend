'use strict';
// STAGED ONLY: activate with coordinated cohort rollout, never as an isolated live patch.
const {id}=require('../staged-child-chat/childChatCore.cjs');
const fail=(code,status)=>{throw Object.assign(new Error(code),{code,status});};
function createLegacyIsolation({readCurrentSession}={}){
 if(typeof readCurrentSession!=='function')throw new TypeError('SESSION_VALIDATOR_REQUIRED');
 // Caller must use the same active transaction for this guard and protected legacy work.
 // authenticated actorId is NEVER read from a body or partner field.
 async function assertLegacy(conn,{claims,conversationId,partnerId}={}){
  await readCurrentSession(conn,claims,{lock:true});const actor=id(claims?.id);
  if(conversationId===undefined&&partnerId===undefined)fail('LEGACY_TARGET_REQUIRED',400);
  const ids=[actor,...(partnerId===undefined?[]:[id(partnerId)])];
  try{
   const [actors]=await conn.query('SELECT id,user_type,status,is_verified FROM users WHERE id=? FOR UPDATE',[actor]);
   if(actors.length!==1||actors[0].status!=='active'||Number(actors[0].is_verified)!==1||!['parent','therapist'].includes(actors[0].user_type))fail('LEGACY_ACTOR_FORBIDDEN',403);
   if(conversationId!==undefined){
    const [conversations]=await conn.query('SELECT participants FROM conversations WHERE id=? FOR UPDATE',[id(conversationId)]);
    let members;try{members=typeof conversations[0]?.participants==='string'?JSON.parse(conversations[0].participants):conversations[0]?.participants;}catch{}
    if(conversations.length!==1||!Array.isArray(members)||members.length!==2)fail('LEGACY_ACTOR_FORBIDDEN',403);
    const actual=members.map(id);if(new Set(actual).size!==2||!actual.includes(actor))fail('LEGACY_ACTOR_FORBIDDEN',403);
    if(partnerId!==undefined&&!actual.includes(id(partnerId)))fail('LEGACY_ACTOR_FORBIDDEN',403);
    ids.push(...actual);
    const [mapped]=await conn.query('SELECT conversation_id FROM aa_child_chat_conversations WHERE conversation_id=? FOR UPDATE',[id(conversationId)]);if(mapped.length)fail('CHILD_CHAT_REQUIRED',409);}
   // Also resolve current neighbors server-side. Collections must still guard
   // each authoritative result; this is never an actor-only listing permission.
   const [neighbors]=await conn.query('SELECT CAST(user_id AS CHAR) AS parent_id, CAST(assigned_therapist_id AS CHAR) AS therapist_id FROM client_profiles WHERE user_id=? OR assigned_therapist_id=? LIMIT 1001 FOR UPDATE',[actor,actor]);
   if(neighbors.length>1000)fail('LEGACY_ISOLATION_UNAVAILABLE',503);
   for(const child of neighbors){ids.push(id(child.parent_id));if(child.therapist_id!==null)ids.push(id(child.therapist_id));}
   // Deny all pair endpoints for either migrated account, including old unmapped history.
   // Prevents a sibling or legacy URL from reopening the parent's pre-migration transcript.
   for(const user of new Set(ids)){const [epochs]=await conn.query('SELECT id FROM aa_chat_assignment_epochs WHERE parent_id=? OR therapist_id=? LIMIT 1 FOR UPDATE',[user,user]);if(epochs.length)fail('CHILD_CHAT_REQUIRED',409);const [heads]=await conn.query('SELECT h.child_id FROM aa_chat_assignment_heads h JOIN client_profiles cp ON cp.id=h.child_id WHERE cp.user_id=? OR cp.assigned_therapist_id=? LIMIT 1 FOR UPDATE',[user,user]);if(heads.length)fail('CHILD_CHAT_REQUIRED',409);}
   return true;
  }catch(e){if(e.code==='CHILD_CHAT_REQUIRED'||e.code==='LEGACY_ACTOR_FORBIDDEN')throw e;fail('LEGACY_ISOLATION_UNAVAILABLE',503);}
 }
 return {assertLegacy};
}
module.exports={createLegacyIsolation};
