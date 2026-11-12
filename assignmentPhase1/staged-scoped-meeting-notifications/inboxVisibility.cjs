'use strict';
// Additive arm only: (legacyPredicate AND existingCore) OR scopedInboxVisibility.
// Existing authenticated recipient/session middleware remains mandatory.
const scopedInboxVisibility=`(n.kind IN ('meeting_changed','meeting_reminder') AND r.status='active' AND r.is_verified=1 AND EXISTS (
 SELECT 1 FROM aa_scoped_meeting_notification_bindings nb
 JOIN aa_scoped_meeting_bindings mb ON mb.meeting_id=nb.meeting_id AND mb.child_id=nb.child_id AND mb.parent_id=nb.parent_id AND mb.therapist_id=nb.therapist_id AND mb.epoch_id=nb.epoch_id AND mb.conversation_id=nb.conversation_id
 JOIN meetings mm ON mm.id=nb.meeting_id AND mm.client_profile_id=nb.child_id AND mm.therapist_id=nb.therapist_id
 JOIN aa_meeting_revisions mr ON mr.meeting_id=mm.id AND mr.revision=nb.revision
 JOIN client_profiles nc ON nc.id=nb.child_id AND nc.user_id=nb.parent_id AND nc.assigned_therapist_id=nb.therapist_id
 JOIN users np ON np.id=nb.parent_id AND np.user_type='parent' AND np.status='active' AND np.is_verified=1
 JOIN users nt ON nt.id=nb.therapist_id AND nt.user_type='therapist' AND nt.status='active' AND nt.is_verified=1
 JOIN aa_chat_assignment_heads nh ON nh.child_id=nb.child_id AND nh.epoch_id=nb.epoch_id
 JOIN aa_chat_assignment_epochs ne ON ne.id=nh.epoch_id AND ne.child_id=nb.child_id AND ne.parent_id=nb.parent_id AND ne.therapist_id=nb.therapist_id AND ne.archived_at IS NULL
 JOIN aa_child_chat_conversations nm ON nm.epoch_id=ne.id AND nm.conversation_id=nb.conversation_id
 JOIN conversations nv ON nv.id=nm.conversation_id AND nv.is_active=1
 JOIN aa_notification_details nd ON nd.notification_id=n.id AND nd.entity_id=nb.meeting_id
 WHERE nb.notification_id=n.id AND nb.recipient_id=n.recipient_id AND nb.kind=n.kind AND n.client_id=nb.child_id AND n.conversation_id=nb.conversation_id
 AND JSON_TYPE(nd.payload)='OBJECT' AND JSON_UNQUOTE(JSON_EXTRACT(nd.payload,'$.meetingId'))=CAST(nb.meeting_id AS CHAR)
 AND JSON_EXTRACT(nd.payload,'$.revision')=nb.revision AND JSON_UNQUOTE(JSON_EXTRACT(nd.payload,'$.childId'))=CAST(nb.child_id AS CHAR)
 AND JSON_UNQUOTE(JSON_EXTRACT(nd.payload,'$.epochId'))=nb.epoch_id AND JSON_UNQUOTE(JSON_EXTRACT(nd.payload,'$.conversationId'))=CAST(nb.conversation_id AS CHAR)
 AND ((nb.kind='meeting_changed' AND JSON_LENGTH(nd.payload)=5) OR (nb.kind='meeting_reminder' AND JSON_LENGTH(nd.payload)=7 AND JSON_EXTRACT(nd.payload,'$.minutes')=nb.minutes AND JSON_UNQUOTE(JSON_EXTRACT(nd.payload,'$.scheduledAt'))=DATE_FORMAT(nb.scheduled_local,'%Y-%m-%d %H:%i:%s')))
 AND (r.metadata IS NULL OR JSON_TYPE(r.metadata)='OBJECT')
 AND (JSON_EXTRACT(r.metadata,'$.auth_session_version') IS NULL OR JSON_TYPE(JSON_EXTRACT(r.metadata,'$.auth_session_version'))='INTEGER')
 AND nb.recipient_session_version=COALESCE(JSON_EXTRACT(r.metadata,'$.auth_session_version'),0)
 AND ((mb.provenance='created_scoped' AND mb.provenance_ref IS NULL AND mb.imported_at IS NULL AND mb.legacy_notes_private=0) OR (mb.provenance IN ('verified_import','current_parent_approved') AND LENGTH(TRIM(mb.provenance_ref))>0 AND mb.imported_at IS NOT NULL AND mb.legacy_notes_private=1))
 AND ((nb.kind='meeting_changed' AND r.user_type='parent' AND r.id=nb.parent_id AND nb.minutes IS NULL AND EXISTS (
 SELECT 1 FROM aa_scoped_meeting_outbox nox WHERE nox.meeting_id=nb.meeting_id AND nox.revision=nb.revision AND nox.recipient_id=nb.recipient_id AND nox.parent_id=nb.parent_id AND nox.therapist_id=nb.therapist_id AND nox.child_id=nb.child_id AND nox.epoch_id=nb.epoch_id AND nox.conversation_id=nb.conversation_id AND ((nox.event_kind='cancelled' AND mm.status='cancelled') OR (nox.event_kind IN ('scheduled','changed') AND mm.status IN ('scheduled','in_progress','completed')))))
 OR (nb.kind='meeting_reminder' AND r.user_type='therapist' AND r.id=nb.therapist_id AND mm.status='scheduled' AND nb.minutes IN (15,10,5) AND nb.scheduled_local=mm.scheduled_at AND nb.expires_at=DATE_SUB(DATE_ADD(nb.scheduled_local,INTERVAL 5 HOUR),INTERVAL (nb.minutes-1) MINUTE) AND nb.expires_at>UTC_TIMESTAMP(3)))
))`;
module.exports={scopedInboxVisibility};
