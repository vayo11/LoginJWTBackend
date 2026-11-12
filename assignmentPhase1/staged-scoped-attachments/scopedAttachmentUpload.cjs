'use strict';
const {randomUUID,createHash}=require('node:crypto');
const {id,epochId}=require('../staged-child-chat/childChatCore.cjs');
const {validateFile}=require('./attachmentPolicy.cjs');
const fail=(code,status=503)=>{throw Object.assign(new Error(code),{code,status});};
// Uses the API's transaction wrapper and the SAME core/session authorization.
// Reserve commits before any external storage operation. Finalization locks the
// current scope and intent through storage verification and atomic message write.
function createScopedAttachmentUpload({store,scan,uuid=randomUUID,scanTimeoutMs=10000,maxConcurrentScans=2}={}){
 if(typeof store?.putKnown!=='function'||scan!==undefined&&typeof scan!=='function'||!Number.isInteger(scanTimeoutMs)||scanTimeoutMs<1||scanTimeoutMs>30000||!Number.isInteger(maxConcurrentScans)||maxConcurrentScans<1||maxConcurrentScans>8)throw Error('ATTACHMENT_UPLOAD_DEPENDENCIES_REQUIRED');
 let scanning=0;
 async function clean(file,meta){
  if(scan===undefined)return;
  if(scanning>=maxConcurrentScans)fail('ATTACHMENT_SCANNER_BUSY',429);
  scanning++;const abort=new AbortController();let timer;
  const task=Promise.resolve().then(()=>scan(file.buffer,{...meta,signal:abort.signal}));task.then(()=>scanning--,()=>scanning--);
  try{const result=await Promise.race([task,new Promise((_,reject)=>{timer=setTimeout(()=>{abort.abort();reject(Error('ATTACHMENT_SCAN_TIMEOUT'));},scanTimeoutMs);})]);if(result?.clean!==true||result.sha256!==meta.sha256)fail('ATTACHMENT_SCAN_REJECTED',400);}finally{clearTimeout(timer);}
 }
 const upload=async function upload(input,{transaction,core}){
  const meta=validateFile(input.file),scope={childId:id(input.childId),epochId:epochId(input.epochId),conversationId:id(input.conversationId)},senderId=id(input.claims?.id),requestId=epochId(input.clientMessageId);
  const digest=createHash('sha256').update(JSON.stringify(['attachment-v1',senderId,scope,meta])).digest('hex');
  const authorize=conn=>core.accessCurrentConversation(conn,{claims:input.claims,...scope});
  const keyArgs=[senderId,requestId];
  const select=async conn=>{const [rows]=await conn.query('SELECT payload_sha256, blob_name, byte_length, content_sha256, filename, mime_type, download_extension, CAST(message_id AS CHAR) AS message_id FROM aa_child_chat_upload_intents WHERE sender_id=? AND request_id=? FOR UPDATE',keyArgs);return rows;};
  function check(rows){if(rows.length!==1||rows[0].payload_sha256!==digest||rows[0].byte_length!==meta.bytes||rows[0].content_sha256!==meta.sha256||rows[0].filename!==meta.filename||rows[0].mime_type!==meta.mime||rows[0].download_extension!==meta.downloadExtension)fail('CHAT_IDEMPOTENCY_CONFLICT',409);return rows[0];}
  async function saved(conn,messageId){const [rows]=await conn.query("SELECT created_at FROM messages WHERE id=? AND conversation_id=? AND remitente_id=? AND tipo='archivo' AND contenido=? AND attachment_url IS NULL FOR UPDATE",[id(messageId),scope.conversationId,senderId,meta.filename]);if(rows.length!==1)fail('CHAT_MESSAGE_INTEGRITY_ERROR',409);return {scope,message:{id:id(messageId),senderId,text:meta.filename,type:'attachment',createdAt:rows[0].created_at,attachment:{messageId:id(messageId)}},duplicate:true};}
  const reserved=await transaction(input.claims,async conn=>{
   await authorize(conn);const rows=await select(conn);
   if(rows.length){const intent=check(rows);return intent.message_id?{complete:await saved(conn,intent.message_id)}:{blobName:intent.blob_name};}
   // Shared key namespace prevents an upload/text collision for the same request.
   const [keys]=await conn.query('SELECT payload_sha256, CAST(message_id AS CHAR) AS message_id FROM aa_child_chat_send_keys WHERE sender_id=? AND request_id=? FOR UPDATE',keyArgs);
   if(keys.length)fail('CHAT_IDEMPOTENCY_CONFLICT',409);
   const blobName='chat/'+epochId(uuid());
   await conn.query('INSERT INTO aa_child_chat_send_keys (sender_id,request_id,payload_sha256) VALUES (?,?,?)',[...keyArgs,digest]);
   await conn.query('INSERT INTO aa_child_chat_upload_intents (sender_id,request_id,payload_sha256,child_id,epoch_id,conversation_id,blob_name,byte_length,content_sha256,filename,mime_type,download_extension) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',[...keyArgs,digest,scope.childId,scope.epochId,scope.conversationId,blobName,meta.bytes,meta.sha256,meta.filename,meta.mime,meta.downloadExtension]);
   await authorize(conn);return {blobName};
  });
  if(reserved.complete)return reserved.complete;
  // Pending intent remains recoverable even when scanner/storage/session fails.
  await clean(input.file,meta);
  return transaction(input.claims,async conn=>{
   await authorize(conn);const intent=check(await select(conn));
   if(intent.message_id)return saved(conn,intent.message_id);
   if(intent.blob_name!==reserved.blobName)fail('CHAT_UPLOAD_INTENT_CHANGED');
   await store.putKnown(intent.blob_name,input.file.buffer,meta);
   await authorize(conn);
   const [insert]=await conn.query("INSERT INTO messages (conversation_id,remitente_id,contenido,tipo,attachment_url,leido) VALUES (?,?,?,'archivo',NULL,0)",[scope.conversationId,senderId,meta.filename]);
   const messageId=id(insert.insertId);
   await conn.query('INSERT INTO aa_private_chat_attachments (message_id,blob_name,byte_length,content_sha256,download_extension) VALUES (?,?,?,?,?)',[messageId,intent.blob_name,meta.bytes,meta.sha256,meta.downloadExtension]);
   await conn.query('UPDATE aa_child_chat_upload_intents SET message_id=?, finalized_at=CURRENT_TIMESTAMP(3) WHERE sender_id=? AND request_id=?',[messageId,...keyArgs]);
   await conn.query('UPDATE aa_child_chat_send_keys SET message_id=? WHERE sender_id=? AND request_id=?',[messageId,...keyArgs]);
   return {...await saved(conn,messageId),duplicate:false};
  });
 };
 Object.defineProperty(upload,'scannerConfigured',{value:typeof scan==='function'});return upload;
}
module.exports={createScopedAttachmentUpload};
