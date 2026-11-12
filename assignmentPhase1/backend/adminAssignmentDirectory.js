'use strict';
// Deliberately read-only release. Writing is a separately staged deliverable.
const ROLES = new Set(['admin', 'superadmin']);
const REASON = 'Esta pantalla permite consultar. Guardar desde aquí aún no está habilitado: falta verificar cupos compartidos, auditoría y acceso al historial y chat.';
const failure = status => Object.assign(new Error('ASSIGNMENT_UNAVAILABLE'), { status });
function id(value) { if (typeof value === 'number' && Number.isSafeInteger(value)) value = String(value); if (typeof value !== 'string' || !/^[1-9]\d{0,19}$/.test(value) || BigInt(value) > 18446744073709551615n) throw failure(503); return value; }
function count(value) { if (typeof value !== 'number' && (typeof value !== 'string' || !/^(0|[1-9]\d*)$/.test(value))) throw failure(503); const n=Number(value); if (!Number.isSafeInteger(n)||n<0) throw failure(503); return n; }
function metadata(value) { try { const m=typeof value==='string'?JSON.parse(value):value; return m&&typeof m==='object'&&!Array.isArray(m)?m:null; } catch { return null; } }
function eligibility(row) {
 const m=metadata(row.metadata); const n=m?(m.max_patients===undefined?20:m.max_patients):null;
 const maxPatients=typeof n==='number'&&Number.isSafeInteger(n)&&n>=0?n:null;
 const activePatients=count(row.active_patients);
 const available=!!m&&(m.is_active===undefined||m.is_active===true);
 return {maxPatients,activePatients,eligible:row.status==='active'&&row.user_type==='therapist'&&available&&maxPatients!==null&&activePatients<maxPatients};
}
function parseQuery(q={}) {
 const keys=new Set(['mode','search','page','limit','therapistSearch','therapistPage']);
 if(!q||typeof q!=='object'||Array.isArray(q)||Object.keys(q).some(k=>!keys.has(k)))throw failure(400);
 for(const v of Object.values(q))if(typeof v!=='string')throw failure(400);
 const page=(v,d=1)=>{if(v===undefined)return d;if(!/^[1-9]\d*$/.test(v)||Number(v)>1000000)throw failure(400);return Number(v);};
 const search=v=>{if(v===undefined)return '';if(Array.from(v).length>120||/[\u0000-\u001f\u007f]/.test(v))throw failure(400);return v.trim();};
 if(q.mode!==undefined&&!['unassigned','assigned'].includes(q.mode))throw failure(400);
 if(q.limit!==undefined&&q.limit!=='20')throw failure(400);
 return {mode:q.mode||'unassigned',search:search(q.search),page:page(q.page),limit:20,therapistSearch:search(q.therapistSearch),therapistPage:page(q.therapistPage)};
}
async function authorize(auth,claims,db,lock=false){const actor=await auth.authorizeTherapistRegistration(claims,db,lock);if(!ROLES.has(actor?.user_type))throw failure(403);return actor;}
function pagination(page,total){return {page,limit:20,total,totalPages:Math.ceil(total/20)};}
function validateRows(rows,p){if(!Array.isArray(rows)||rows.length!==Math.max(0,Math.min(20,p.total-(p.page-1)*20)))throw failure(503);}
function createService({pool,auth}){
 return async(claims,query)=>{
  const q=parseQuery(query);let c,started=false,discard=false;
  try {
   await authorize(auth,claims,pool);
   c=await pool.getConnection();await c.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');await c.query('START TRANSACTION READ ONLY');started=true;
   await authorize(auth,claims,c);
   const where=`WHERE cp.assigned_therapist_id IS ${q.mode==='assigned'?'NOT ':''}NULL AND LOCATE(LOWER(?),LOWER(COALESCE(cp.nombre_nino,'')))>0`;
   const [[total]]=await c.query(`SELECT COUNT(*) AS total FROM client_profiles cp ${where}`,[q.search]);
   const p=pagination(q.page,count(total?.total));
   const [children]=await c.query(`SELECT CAST(cp.id AS CHAR) AS id, cp.nombre_nino AS name, CAST(cp.assigned_therapist_id AS CHAR) AS assignedTherapistId, tu.name AS therapistName FROM client_profiles cp LEFT JOIN users tu ON tu.id=cp.assigned_therapist_id AND tu.user_type='therapist' ${where} ORDER BY cp.id LIMIT ? OFFSET ?`,[q.search,20,(q.page-1)*20]);
   validateRows(children,p);
   const tw="WHERE u.user_type='therapist' AND LOCATE(LOWER(?),LOWER(COALESCE(u.name,'')))>0";
   const [[tt]]=await c.query(`SELECT COUNT(*) AS total FROM users u ${tw}`,[q.therapistSearch]);
   const tp=pagination(q.therapistPage,count(tt?.total));
   const [therapists]=await c.query(`SELECT CAST(u.id AS CHAR) AS id,u.name,u.user_type,u.status,CAST(u.metadata AS CHAR) AS metadata,(SELECT COUNT(*) FROM client_profiles cp WHERE cp.assigned_therapist_id=u.id) AS active_patients FROM users u ${tw} ORDER BY u.name,u.id LIMIT ? OFFSET ?`,[q.therapistSearch,20,(q.therapistPage-1)*20]);
   validateRows(therapists,tp);
   const text=v=>typeof v==='string'&&v.trim()?v.trim():null;
   const result={success:true,children:children.map(r=>({id:id(r.id),name:text(r.name)||'Nombre no registrado',assignedTherapistId:r.assignedTherapistId==null?null:id(r.assignedTherapistId),therapistName:text(r.therapistName),assignmentEpochId:null})),therapists:therapists.map(r=>({id:id(r.id),name:text(r.name)||'Nombre no registrado',...eligibility(r)})),pagination:p,therapistPagination:tp,writeAvailability:{enabled:false,reason:REASON}};
   for(const list of [result.children,result.therapists])if(new Set(list.map(x=>x.id)).size!==list.length)throw failure(503);
   await c.rollback();started=false;c.release();c=null;
   await authorize(auth,claims,pool);
   return result;
  }catch(e){if(started&&c)try{await c.rollback();}catch{discard=true;try{c.destroy();}catch{}}throw failure([400,401,403].includes(e?.status)?e.status:503);}
  finally{if(c&&!discard)c.release();}
 };
}
function createHandlers({pool,auth}={}){
 pool=pool||require('../config/database');auth=auth||require('../middleware/therapistRegistrationAdmin');
 const read=createService({pool,auth});
 const headers=res=>res.set({'Cache-Control':'private, no-store',Pragma:'no-cache','X-Content-Type-Options':'nosniff'});
 const respond=(res,e)=>res.status([400,401,403].includes(e?.status)?e.status:503).json({success:false,message:e?.status===400?'La consulta no es válida.':e?.status===401?'La sesión ya no es válida.':e?.status===403?'Esta función requiere una cuenta admin o superadmin.':'No se pudo consultar las asignaciones. Inténtalo nuevamente.'});
 return {
  list(req,res){headers(res);return auth.requireTherapistRegistrationAdmin(req,res,async()=>{try{const result=await read(req.therapistRegistrationClaims,req.query);if(!req.aborted&&!res.destroyed&&!res.writableEnded)return res.json(result);}catch(e){return respond(res,e);}});},
  write(req,res){headers(res);return auth.requireTherapistRegistrationAdmin(req,res,async()=>{try{await authorize(auth,req.therapistRegistrationClaims,pool);return res.status(503).json({success:false,code:'ASSIGNMENT_SAFETY_PENDING',message:REASON});}catch(e){return respond(res,e);}});}
 };
}
module.exports={createHandlers,createService,parseQuery,eligibility,id,count,authorize,REASON};
