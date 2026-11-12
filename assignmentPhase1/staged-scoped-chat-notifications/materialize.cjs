'use strict';
const {authorizeMessage,sourceJoins,sourcePredicate,validRecipientSession}=require('./scopePolicy.cjs');
async function observeScopedChatMessages(conn,now){
 if(!(now instanceof Date)||!Number.isFinite(now.getTime()))throw Error('CHAT_NOTICE_CLOCK_INVALID');
 // Anti-join, not an ID watermark: catches transactions committed out of order.
 // Caller is the existing lifecycle transaction under aa_lifecycle_state lock.
 const [messages]=await conn.query(`SELECT CAST(m.id AS CHAR) AS message_id ${sourceJoins}
 LEFT JOIN aa_scoped_chat_notification_bindings nb ON nb.message_id=m.id
 WHERE nb.message_id IS NULL AND m.leido=0 AND ${sourcePredicate} AND ${validRecipientSession} ORDER BY e.parent_id,e.child_id,m.id LIMIT 100`);
 for(const item of messages){let b;try{b=await authorizeMessage(conn,{messageId:item.message_id});}catch(e){if(e.code==='SCOPED_CHAT_NOTICE_STALE')continue;throw e;}
 if(![0,'0'].includes(b.message_read))continue;
 const key=`scoped-chat:${b.message_id}:${b.recipient_id}`;
 const [insert]=await conn.query("INSERT INTO aa_notifications (recipient_id,event_key,kind,actor_id,message_id,client_id,conversation_id,title,body) VALUES (?,?,'message',?,?,?,?,?,?)",[b.recipient_id,key,b.sender_id,b.message_id,b.child_id,b.conversation_id,'Nuevo mensaje','Tienes un nuevo mensaje. Abre el chat para verlo.']);
 if(insert.affectedRows!==1)throw Error('SCOPED_CHAT_NOTICE_INSERT_FAILED');const nid=String(insert.insertId);
 await conn.query('INSERT INTO aa_notification_details (notification_id,entity_id,payload,expires_at) VALUES (?,?,?,NULL)',[nid,b.message_id,JSON.stringify({messageId:b.message_id,childId:b.child_id,epochId:b.epoch_id,conversationId:b.conversation_id})]);
 await conn.query('INSERT INTO aa_scoped_chat_notification_bindings (notification_id,message_id,sender_id,recipient_id,recipient_session_version,message_type,child_id,parent_id,therapist_id,epoch_id,conversation_id) VALUES (?,?,?,?,?,?,?,?,?,?,?)',[nid,b.message_id,b.sender_id,b.recipient_id,b.recipient_session_version,b.message_type,b.child_id,b.parent_id,b.therapist_id,b.epoch_id,b.conversation_id]);
 }
}
module.exports={observeScopedChatMessages};
