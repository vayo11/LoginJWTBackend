'use strict';
// Intended independent mount /api/auth/legacy-continuity, never auto-mounted.
function createLegacyContinuityRouter({Router,authenticate,api}={}){
 if(typeof Router!=='function'||typeof authenticate!=='function'||typeof api?.messages!=='function')throw Error('CONTINUITY_ROUTER_DEPENDENCIES_REQUIRED');
 const router=Router();const handle=bytes=>async(req,res)=>{
  res.set({'Cache-Control':'private, no-store','Pragma':'no-cache','X-Content-Type-Options':'nosniff'});
  try{const q=req.query||{},allowed=['childId','epochId','conversationId','legacyConversationId','beforeMessageId','limit'];if(Object.keys(q).some(k=>!allowed.includes(k)))throw Object.assign(Error('INVALID_QUERY'),{status:400});const input={...q,claims:req.user};if(input.limit!==undefined)input.limit=typeof input.limit==='string'&&/^[1-9]\d?$/.test(input.limit)?Number(input.limit):NaN;if(bytes){input.messageId=req.params.messageId;const result=await api.downloadAttachment(input);res.set(result.headers);return res.status(200).end(result.bytes);}return res.json({success:true,...await api.messages(input)});}catch(e){return res.status([400,401,403,404,409,503].includes(e.status)?e.status:503).json({success:false,code:['CONTINUITY_COMMIT_OUTCOME_UNKNOWN','CONTINUITY_NOT_READY'].includes(e.code)?e.code:'CONTINUITY_REQUEST_FAILED'});}
 };router.get('/messages',authenticate,handle(false));router.get('/attachments/:messageId',authenticate,handle(true));return router;
}
module.exports={createLegacyContinuityRouter};
