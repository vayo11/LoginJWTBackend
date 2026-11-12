'use strict';
const {sourceJoins,sourcePredicate}=require('./scopePolicy.cjs');
// Additive arm only. Original current-session route middleware remains required.
// All list/count/open/read mutation paths must use this SAME predicate.
const scopedChatInboxVisibility=`(n.kind='message' AND r.status='active' AND r.is_verified=1 AND EXISTS (
 SELECT 1 ${sourceJoins}
 JOIN aa_scoped_chat_notification_bindings nb ON nb.message_id=m.id AND nb.sender_id=m.remitente_id AND nb.message_type=m.tipo AND nb.child_id=e.child_id AND nb.parent_id=e.parent_id AND nb.therapist_id=e.therapist_id AND nb.epoch_id=e.id AND nb.conversation_id=c.conversation_id
 JOIN aa_notification_details nd ON nd.notification_id=nb.notification_id AND nd.entity_id=nb.message_id AND nd.expires_at IS NULL
 WHERE ${sourcePredicate} AND nb.notification_id=n.id AND n.message_id=nb.message_id AND n.actor_id=nb.sender_id AND n.recipient_id=nb.recipient_id AND n.client_id=nb.child_id AND n.conversation_id=nb.conversation_id
 AND ((r.user_type='parent' AND r.id=nb.parent_id AND nb.sender_id=nb.therapist_id) OR (r.user_type='therapist' AND r.id=nb.therapist_id AND nb.sender_id=nb.parent_id))
 AND JSON_TYPE(nd.payload)='OBJECT' AND JSON_LENGTH(nd.payload)=4
 AND JSON_UNQUOTE(JSON_EXTRACT(nd.payload,'$.messageId'))=CAST(nb.message_id AS CHAR)
 AND JSON_UNQUOTE(JSON_EXTRACT(nd.payload,'$.childId'))=CAST(nb.child_id AS CHAR)
 AND JSON_UNQUOTE(JSON_EXTRACT(nd.payload,'$.epochId'))=nb.epoch_id
 AND JSON_UNQUOTE(JSON_EXTRACT(nd.payload,'$.conversationId'))=CAST(nb.conversation_id AS CHAR)
 AND (r.metadata IS NULL OR JSON_TYPE(r.metadata)='OBJECT')
 AND (JSON_EXTRACT(r.metadata,'$.auth_session_version') IS NULL OR (JSON_TYPE(JSON_EXTRACT(r.metadata,'$.auth_session_version'))='INTEGER' AND JSON_EXTRACT(r.metadata,'$.auth_session_version') BETWEEN 0 AND 9007199254740991))
 AND nb.recipient_session_version=COALESCE(JSON_EXTRACT(r.metadata,'$.auth_session_version'),0)
))`;
module.exports={scopedChatInboxVisibility};
