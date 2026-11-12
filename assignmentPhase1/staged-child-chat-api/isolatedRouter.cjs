'use strict';
// New opt-in router factory; never imports or mounts in any existing application.
function createChildChatRouter({Router,authenticate,api,parseAttachment}={}){
 if(typeof Router!=='function'||typeof authenticate!=='function'||!api)throw new TypeError('CHAT_ROUTER_DEPENDENCIES_REQUIRED');
 const router=Router();
 const number=v=>v===undefined?undefined:(typeof v==='string'&&/^[1-9]\d{0,2}$/.test(v)?Number(v):NaN);
 const input=req=>{const s=req.method==='GET'?req.query:req.body;return {...s,claims:req.user,...(s?.limit!==undefined?{limit:req.method==='GET'?number(s.limit):s.limit}:{})};};
 const handle=(method,{bytes=false}={})=>async(req,res)=>{
  res.set({'Cache-Control':'private, no-store','Pragma':'no-cache','X-Content-Type-Options':'nosniff'});
  try{
   const data=input(req);if(bytes)data.messageId=req.params.messageId;
   const result=await api[method](data);
   if(bytes){res.set(result.headers);return res.status(200).end(result.bytes);}
   return res.json({success:true,...result});
  }catch(e){const status=[400,401,403,404,409,423,429,503].includes(e.status)?e.status:503;
   const code=e.code==='CHAT_COMMIT_OUTCOME_UNKNOWN'?e.code:e.code==='CHAT_IDEMPOTENCY_CONFLICT'?e.code:e.code==='CHAT_COHORT_NOT_READY'?e.code:'CHAT_REQUEST_FAILED';
   return res.status(status).json({success:false,code});
  }
 };
 router.get('/mode',authenticate,handle('mode'));
 router.get('/current',authenticate,handle('listCurrent'));
 router.get('/messages',authenticate,handle('listMessages'));
 router.post('/messages',authenticate,handle('sendText'));
 router.get('/history/children',authenticate,handle('listHistoryChildren'));
 router.get('/history',authenticate,handle('listHistory'));
 router.post('/history/requests',authenticate,handle('requestHistory'));
 router.get('/history/messages',authenticate,handle('readHistory'));
 router.get('/history/reviews',authenticate,handle('listHistoryRequests'));
 router.post('/history/reviews',authenticate,handle('reviewHistory'));
 router.get('/attachments/:messageId',authenticate,handle('downloadAttachment',{bytes:true}));
 if(parseAttachment!==undefined){
  if(typeof parseAttachment!=='function'||parseAttachment.boundedAttachmentParser!==true||typeof api.authorizeUpload!=='function'||typeof api.uploadAttachment!=='function')throw new TypeError('CHAT_UPLOAD_ROUTER_DEPENDENCIES_REQUIRED');
  const authorizeUpload=async(req,res,next)=>{try{await api.authorizeUpload({claims:req.user});return next();}catch(e){return res.status([401,403,423].includes(e.status)?e.status:503).json({success:false,code:'CHAT_UPLOAD_NOT_AVAILABLE'});}};
  router.post('/attachments',authenticate,authorizeUpload,parseAttachment,async(req,res)=>{req.body={...req.body,file:req.file};return handle('uploadAttachment')(req,res);});
 }
 return router;
}
module.exports={createChildChatRouter};
