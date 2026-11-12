'use strict';
// Intended separate mount /api/auth/legacy-history. Never mounted automatically.
function createLegacyHistoryRouter({Router,authenticate,api}={}){
 if(typeof Router!=='function'||typeof authenticate!=='function'||!api)throw new TypeError('LEGACY_ROUTER_DEPENDENCIES_REQUIRED');
 const router=Router();const handle=method=>async(req,res)=>{
  res.set({'Cache-Control':'private, no-store','Pragma':'no-cache','X-Content-Type-Options':'nosniff'});
  try{const source=req.method==='GET'?req.query:req.body;const input={...source,claims:req.user};if(req.method==='GET'&&input.limit!==undefined)input.limit=typeof input.limit==='string'&&/^[1-9]\d?$/.test(input.limit)?Number(input.limit):NaN;return res.json({success:true,...await api[method](input)});}
  catch(e){const status=[400,401,403,404,409,429,503].includes(e.status)?e.status:503;return res.status(status).json({success:false,code:['LEGACY_COMMIT_OUTCOME_UNKNOWN','LEGACY_HISTORY_NOT_READY'].includes(e.code)?e.code:'LEGACY_REQUEST_FAILED'});}
 };
 router.get('/conversations',authenticate,handle('listConversations'));router.post('/requests',authenticate,handle('request'));router.get('/requests',authenticate,handle('listRequests'));router.get('/reviews',authenticate,handle('listReviews'));router.post('/reviews',authenticate,handle('review'));router.get('/messages',authenticate,handle('messages'));return router;
}
module.exports={createLegacyHistoryRouter};
