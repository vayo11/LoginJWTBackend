'use strict';
const {assertLegacyMeetingNotice}=require('../staged-scoped-meetings/meetingNotificationPolicy.cjs');
async function eligible(conn,meetingId,recipientId){try{await assertLegacyMeetingNotice(conn,{meetingId,recipientId});return true;}catch(e){if(['MEETING_NOTICE_STALE','SCOPED_MEETING_NOTICE_REQUIRED'].includes(e.code))return false;throw e;}}
module.exports={eligible};
