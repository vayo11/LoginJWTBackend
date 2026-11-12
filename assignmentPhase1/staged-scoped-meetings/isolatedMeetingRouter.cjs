'use strict';
// Isolated opt-in router proposal, mounted under /scoped-meetings only after
// coordinated rollout. Authentication must verify JWT before assigning req.user.
function createScopedMeetingRouter({Router,authenticate,api}={}){
 if(typeof Router!=='function'||typeof authenticate!=='function'||!api||!['list','next','create','update','cancel','resolve'].every(k=>typeof api[k]==='function'))throw new TypeError('MEETING_ROUTER_DEPENDENCIES_REQUIRED');
 const router=Router();
 const handle=method=>async(req,res)=>{
  res.set({'Cache-Control':'private, no-store','Pragma':'no-cache','X-Content-Type-Options':'nosniff'});
  try{const raw=req.method==='GET'?req.query:req.body;const input={...raw,claims:req.user};
   if(req.method==='GET'&&input.limit!==undefined)input.limit=typeof input.limit==='string'&&/^[1-9]\d{0,2}$/.test(input.limit)?Number(input.limit):NaN;
   if(req.params?.id!==undefined)input.meetingId=req.params.id;
   return res.json({success:true,...await api[method](input)});
  }catch(e){const status=[400,401,403,404,409,423,429,503].includes(e.status)?e.status:503;
   const publicCodes=new Set(['MEETING_COHORT_NOT_READY','MEETING_COMMIT_OUTCOME_UNKNOWN','MEETING_REQUEST_CONFLICT','MEETING_REVISION_CONFLICT','MEETING_SCHEDULE_OVERLAP','MEETING_VIDEO_POLICY_DENIED','MEETING_FUTURE_DATE_REQUIRED','MEETING_SCOPE_REVIEW_REQUIRED']);
   return res.status(status).json({success:false,code:publicCodes.has(e.code)?e.code:'MEETING_REQUEST_FAILED'});
  }
 };
 router.get('/',authenticate,handle('list'));
 router.get('/next',authenticate,handle('next'));
 router.get('/:id/resolve',authenticate,handle('resolve'));
 router.post('/',authenticate,handle('create'));
 router.patch('/:id',authenticate,handle('update'));
 router.delete('/:id',authenticate,handle('cancel'));
 return router;
}
module.exports={createScopedMeetingRouter};
