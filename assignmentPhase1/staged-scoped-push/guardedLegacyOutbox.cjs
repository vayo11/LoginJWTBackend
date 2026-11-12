'use strict';
const {randomUUID}=require('node:crypto');
const {authorizeLegacyNotice}=require('./legacyNotificationGuard.cjs');
// Replaces old worker only in coordinated deployment. No timer/network starts on import.
function createGuardedLegacyOutbox({db,dispatch,ready=false}={}){
 if(typeof db?.getConnection!=='function'||typeof db?.query!=='function'||typeof dispatch!=='function')throw Error('LEGACY_OUTBOX_DEPENDENCIES_REQUIRED');
 let busy=false;
 async function tick(){if(!ready)throw Error('LEGACY_OUTBOX_NOT_READY');if(busy)return;busy=true;const lease=randomUUID();
  try{await db.query(`UPDATE chat_notification_outbox SET lock_token=?,locked_until=DATE_ADD(NOW(3),INTERVAL 120 SECOND)
    WHERE delivered_at IS NULL AND suppressed_at IS NULL AND available_at<=NOW(3) AND (locked_until IS NULL OR locked_until<NOW(3)) ORDER BY id LIMIT 5`,[lease]);
   const [events]=await db.query('SELECT id,message_id,recipient_id,attempts FROM chat_notification_outbox WHERE lock_token=? AND delivered_at IS NULL AND suppressed_at IS NULL',[lease]);
   for(const candidate of events){const conn=await db.getConnection();let committing=false,discard=false;
    try{await conn.beginTransaction();const [claimed]=await conn.query('SELECT id,message_id,recipient_id,attempts FROM chat_notification_outbox WHERE id=? AND lock_token=? AND delivered_at IS NULL AND suppressed_at IS NULL FOR UPDATE',[candidate.id,lease]);
     if(claimed.length!==1){await conn.rollback();continue;}const event=claimed[0];
     const permission=await authorizeLegacyNotice(conn,{messageId:event.message_id,recipientId:event.recipient_id});
     if(!permission.allowed){await conn.query('UPDATE chat_notification_outbox SET suppressed_at=NOW(3),suppression_reason=?,lock_token=NULL,locked_until=NULL WHERE id=? AND lock_token=?',[permission.reason,event.id,lease]);}
     else{const [rows]=await conn.query(`SELECT m.id,m.remitente_id,m.conversation_id,m.contenido,m.tipo,m.attachment_url,m.created_at,u.name AS sender_name,CAST(n.id AS CHAR) AS notification_id
       FROM messages m JOIN users u ON u.id=m.remitente_id LEFT JOIN aa_notifications n ON n.message_id=m.id AND n.recipient_id=? AND n.kind='message' WHERE m.id=?`,[event.recipient_id,event.message_id]);
      if(rows.length!==1)throw Error('LEGACY_NOTICE_METADATA_INVALID');const m=rows[0];
      // Caller MUST bound dispatch to <=10s, preserving existing HTTPS/secret behavior.
      // User locks serialize this authorization with assignment/epoch rotation.
      await dispatch({id:m.id,from:permission.senderId,to:permission.recipientId,senderName:m.sender_name,notificationId:m.notification_id,content:m.contenido,messageType:m.tipo,attachmentUrl:m.attachment_url,conversationId:permission.conversationId,timestamp:m.created_at});
      await conn.query('UPDATE chat_notification_outbox SET delivered_at=NOW(3),lock_token=NULL,locked_until=NULL WHERE id=? AND lock_token=?',[event.id,lease]);}
     committing=true;await conn.commit();
    }catch(e){if(committing){discard=true;}else{try{await conn.rollback();}catch{discard=true;}}
     // Outcome unknown after COMMIT: do not report success or release this connection.
     // Existing server event-id dedupe remains necessary for a later lease recovery.
     if(!committing)await db.query('UPDATE chat_notification_outbox SET attempts=attempts+1,lock_token=NULL,locked_until=NULL,available_at=DATE_ADD(NOW(3),INTERVAL 60 SECOND) WHERE id=? AND lock_token=?',[candidate.id,lease]);
    }finally{if(discard)conn.destroy();else conn.release();}
   }
  }finally{busy=false;}
 }
 return {tick};
}
module.exports={createGuardedLegacyOutbox};
