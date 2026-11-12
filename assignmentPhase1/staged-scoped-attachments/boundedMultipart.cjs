'use strict';
const {MAX_BYTES}=require('./attachmentPolicy.cjs');
// Caller injects reputable existing multer dependency; no package install here.
// Route installs authentication + fresh DB session check BEFORE this parser.
function createBoundedAttachmentParser({multer}={}){
 if(typeof multer!=='function'||typeof multer.memoryStorage!=='function')throw Error('ATTACHMENT_MULTIPART_REQUIRED');
 const parse=multer({storage:multer.memoryStorage(),limits:{fileSize:MAX_BYTES,files:1,fields:4,fieldSize:128,fieldNameSize:32,parts:5,headerPairs:50}}).single('file');
 const handler=(req,res,next)=>parse(req,res,error=>{
  if(error)return res.status(400).json({success:false,code:'ATTACHMENT_MULTIPART_INVALID'});
  const fields=Object.keys(req.body||{}).sort();
  if(JSON.stringify(fields)!==JSON.stringify(['childId','clientMessageId','conversationId','epochId'])||fields.some(k=>typeof req.body[k]!=='string')||!req.file)return res.status(400).json({success:false,code:'ATTACHMENT_MULTIPART_INVALID'});
  return next();
 });
 Object.defineProperty(handler,'boundedAttachmentParser',{value:true});return handler;
}
module.exports={createBoundedAttachmentParser};
