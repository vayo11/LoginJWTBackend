'use strict';
// Opt-in composition only. Not mounted by any live application.
const {createChildChatApi}=require('../staged-child-chat-api/childChatApi.cjs');
const {createChildChatRouter}=require('../staged-child-chat-api/isolatedRouter.cjs');
const {createPrivateAttachmentReader}=require('../staged-private-attachments/privateAttachmentReader.cjs');
const {createScopedAttachmentUpload}=require('./scopedAttachmentUpload.cjs');
const {createBoundedAttachmentParser}=require('./boundedMultipart.cjs');
function createAttachmentChat({pool,core,readCurrentSession,store,scan,multer,Router,authenticate,coordinatedReady=false,scopedCallsReady=false,scopedAttachmentsReady=false}={}){
 const attachmentReader=createPrivateAttachmentReader({core,store});
 const attachmentUploader=scopedAttachmentsReady?createScopedAttachmentUpload({store,scan}):undefined;
 const parseAttachment=scopedAttachmentsReady?createBoundedAttachmentParser({multer}):undefined;
 const api=createChildChatApi({pool,core,readCurrentSession,attachmentReader,attachmentUploader,coordinatedReady,scopedCallsReady,scopedAttachmentsReady});
 const router=createChildChatRouter({Router,authenticate,api,parseAttachment});
 return {api,router};
}
module.exports={createAttachmentChat};
