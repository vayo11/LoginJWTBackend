'use strict';
// Server-only caller. A saved profile is independent of clinical initialization.
const {createHash}=require('node:crypto');
const {therapyOutcome}=require('../utils/therapyOutcome');
function positive(value){return Number.isSafeInteger(value)&&value>0;}
function operationId(clientId,parentUserId,date){
 return 'onboarding_'+createHash('sha256').update(JSON.stringify(['onboarding_v1',clientId,parentUserId,date])).digest('hex').slice(0,52);
}
function configuration(env){
 if(String(env.ROUTINE_ONBOARDING_ENABLED||'false').trim().toLowerCase()!=='true')return null;
 const token=env.ROUTINE_ONBOARDING_TOKEN;
 if(typeof token!=='string'||token.length<32||[env.ROUTINE_JOB_TOKEN,env.tokenJob,env.ROUTINE_ACTIVITIES_TOKEN].filter(Boolean).includes(token))return null;
 let origin;try{origin=new URL(env.ROUTINE_ONBOARDING_ORIGIN||'https://api3ia.autismoamigo.com');}catch{return null;}
 if(origin.protocol!=='https:'||origin.username||origin.password||origin.search||origin.hash||origin.pathname!=='/')return null;
 return {origin:origin.origin,token};
}
function confirmed(data,payload){
 const t=data?.terapia,i=data?.therapy_identity;
 return data?.status==='success'&&!data.error&&data.onboarding_contract_version===1&&
  data.operation_id===payload.operation_id&&positive(data.revision)&&data.client_profile_id===payload.client_id&&
  t?.namespace==='enfoques_terapeuticos_v1'&&positive(t.id)&&typeof t.codigo==='string'&&t.codigo.trim()!==''&&
  typeof t.nombre==='string'&&t.nombre.trim()!==''&&i?.canonical_catalog_id===t.id&&i.code===t.codigo&&
  ['legacy_therapy_v1','enfoques_terapeuticos_v1'].includes(i.namespace)&&positive(i.input_id)&&
  Array.isArray(data.actividades)&&data.actividades.length>0&&
  Array.isArray(data.rutinas_registradas)&&data.rutinas_registradas.length>0&&
  data.rutinas_registradas.every(r=>positive(r.rutina_id)&&positive(r.activity_id));
}
async function initializeTherapy({clientId,parentUserId,date,minimalData},{env=process.env,post}={}){
 const pending=()=>therapyOutcome(null);const cfg=configuration(env);
 if(!cfg||typeof post!=='function')return pending();
 if(!positive(clientId)||!positive(parentUserId)||typeof date!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(date)||
    !minimalData||minimalData.age_contract_version!==2||minimalData.age_unit!=='years'||minimalData.age_as_of!==date)return pending();
 const payload={onboarding_contract_version:1,client_id:clientId,parent_user_id:parentUserId,
  operation_id:operationId(clientId,parentUserId,date),fecha:date,forzar:false,minimal_data:minimalData};
 try{
  const response=await post(cfg.origin+'/api/asignar-terapia-minima',payload,{timeout:8000,maxRedirects:0,
   headers:{Authorization:'Bearer '+cfg.token,'Content-Type':'application/json'},validateStatus:()=>true});
  if(response.status<200||response.status>=300||!confirmed(response.data,payload))return pending();
  return therapyOutcome(response.data);
 }catch{return pending();} // No DB fallback, ABA guess, retry with new ID, or raw-error logging.
}
module.exports={initializeTherapy,operationId,configuration,confirmed};
