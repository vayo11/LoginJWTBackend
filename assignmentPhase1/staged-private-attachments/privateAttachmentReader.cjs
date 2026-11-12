'use strict';
// Same active transaction as childChatCore. Server adapter must send only after
// successful commit; no URL/SAS response. Connected only through staged routers.
const {id}=require('../staged-child-chat/childChatCore.cjs');
const bad=()=>{throw Object.assign(new Error('ATTACHMENT_NOT_AVAILABLE'),{status:404,code:'ATTACHMENT_NOT_AVAILABLE'});};
function createPrivateAttachmentReader({core,store}={}){
 if(!core||typeof core.accessCurrentConversation!=='function'||typeof core.accessHistory!=='function'||!store||typeof store.read!=='function')throw new Error('ATTACHMENT_ADAPTERS_REQUIRED');
 return async function read(conn,input){
  if(!input||!['current','history'].includes(input.mode))bad();
  const authorize=()=>input.mode==='current'?core.accessCurrentConversation(conn,input):core.accessHistory(conn,input);
  const scope=await authorize(),messageId=id(input.messageId);
  const [rows]=await conn.query('SELECT p.blob_name, p.byte_length, p.content_sha256, p.download_extension FROM aa_private_chat_attachments p JOIN messages m ON m.id = p.message_id WHERE m.id = ? AND m.conversation_id = ? FOR UPDATE',[messageId,id(scope.conversationId)]);
  if(rows.length!==1)bad(); // Legacy URL-only attachments intentionally have no mapping.
  const bytes=await store.read(rows[0].blob_name,{bytes:rows[0].byte_length,sha256:rows[0].content_sha256});
  if(!Buffer.isBuffer(bytes)||!bytes.length||bytes.length>10*1024*1024)bad();
  const final=await authorize(); // Includes history grant expiry after storage I/O.
  if(id(final.conversationId)!==id(scope.conversationId))bad();
  const extension=rows[0].download_extension;
  const downloadName=require('../staged-scoped-attachments/attachmentPolicy.cjs').DOWNLOAD_EXTENSIONS.includes(extension)?'archivo.'+extension:'attachment';
  return {bytes,headers:{'Content-Type':'application/octet-stream','Content-Disposition':'attachment; filename="'+downloadName+'"','Cache-Control':'private, no-store, max-age=0','Pragma':'no-cache','X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'none'; sandbox",'Content-Length':String(bytes.length)}};
 };
}
module.exports={createPrivateAttachmentReader};
