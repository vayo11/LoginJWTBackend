'use strict';
const {id}=require('../staged-child-chat/childChatCore.cjs');
const deny=reason=>({allowed:false,reason});
// Same active transaction as the outbox event. No body-supplied sender or peer is trusted.
async function authorizeLegacyNotice(conn,{messageId,recipientId}){
 messageId=id(messageId);recipientId=id(recipientId);
 const sql='SELECT m.conversation_id,m.remitente_id,c.participants FROM messages m JOIN conversations c ON c.id=m.conversation_id WHERE m.id=?';
 const [initial]=await conn.query(sql,[messageId]);if(initial.length!==1)return deny('missing_message');
 const members=r=>{let a=r.participants;try{if(typeof a==='string')a=JSON.parse(a);if(!Array.isArray(a)||a.length!==2)throw Error();a=a.map(id);if(new Set(a).size!==2)throw Error();return a.sort((x,y)=>BigInt(x)<BigInt(y)?-1:1);}catch{return null;}};
 const actual=members(initial[0]);if(!actual||!actual.includes(recipientId)||recipientId===id(initial[0].remitente_id)||!actual.includes(id(initial[0].remitente_id)))return deny('invalid_participants');
 const users=[];for(const actor of actual){const [rows]=await conn.query('SELECT id,user_type,status,is_verified FROM users WHERE id=?',[actor]);if(rows.length!==1||rows[0].status!=='active'||Number(rows[0].is_verified)!==1||!['parent','therapist'].includes(rows[0].user_type))return deny('account_ineligible');users.push(rows[0]);}
 const parent=users.find(u=>u.user_type==='parent'),therapist=users.find(u=>u.user_type==='therapist');if(!parent||!therapist)return deny('invalid_roles');
 // Match assignment writer order: canonical parent, child, then therapist.
 // Discovery above was nonlocking; each role is reread after its lock.
 const [lockedParent]=await conn.query('SELECT id,user_type,status,is_verified FROM users WHERE id=? FOR UPDATE',[id(parent.id)]);
 if(lockedParent.length!==1||id(lockedParent[0].id)!==id(parent.id)||lockedParent[0].user_type!=='parent'||lockedParent[0].status!=='active'||Number(lockedParent[0].is_verified)!==1)return deny('account_ineligible');
 const [related]=await conn.query('SELECT id FROM client_profiles WHERE user_id=? AND assigned_therapist_id=? LIMIT 1 FOR UPDATE',[id(parent.id),id(therapist.id)]);if(!related.length)return deny('assignment_revoked');
 const [lockedTherapist]=await conn.query('SELECT id,user_type,status,is_verified FROM users WHERE id=? FOR UPDATE',[id(therapist.id)]);
 if(lockedTherapist.length!==1||id(lockedTherapist[0].id)!==id(therapist.id)||lockedTherapist[0].user_type!=='therapist'||lockedTherapist[0].status!=='active'||Number(lockedTherapist[0].is_verified)!==1)return deny('account_ineligible');
 const [locked]=await conn.query(sql+' FOR UPDATE',[messageId]);if(locked.length!==1||JSON.stringify(members(locked[0]))!==JSON.stringify(actual)||id(locked[0].conversation_id)!==id(initial[0].conversation_id)||id(locked[0].remitente_id)!==id(initial[0].remitente_id))return deny('participants_changed');
 for(const actor of actual){const [epochs]=await conn.query('SELECT id FROM aa_chat_assignment_epochs WHERE parent_id=? OR therapist_id=? LIMIT 1 FOR UPDATE',[actor,actor]);if(epochs.length)return deny('scoped_cohort');const [heads]=await conn.query('SELECT h.child_id FROM aa_chat_assignment_heads h JOIN client_profiles cp ON cp.id=h.child_id WHERE cp.user_id=? OR cp.assigned_therapist_id=? LIMIT 1 FOR UPDATE',[actor,actor]);if(heads.length)return deny('scoped_cohort');}
 const [mapped]=await conn.query('SELECT conversation_id FROM aa_child_chat_conversations WHERE conversation_id=? FOR UPDATE',[id(locked[0].conversation_id)]);if(mapped.length)return deny('scoped_cohort');
 return {allowed:true,conversationId:id(locked[0].conversation_id),senderId:id(locked[0].remitente_id),recipientId};
}
module.exports={authorizeLegacyNotice};
