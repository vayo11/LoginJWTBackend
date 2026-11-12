'use strict';
// Server-only caller. A saved profile is independent of clinical initialization.
const {createHash}=require('node:crypto');
const {therapyOutcome,therapyOutcomeV2,pendingTherapyOutcomeV2}=require('../utils/therapyOutcome');
const {loadCatalog}=require('../lib/therapyMasterContract.cjs');
const {nativeOnboardingRequest}=require('../lib/onboardingRequest.cjs');
const {parseDate}=require('../utils/age');
function positive(value){return Number.isSafeInteger(value)&&value>0;}
function operationId(clientId,parentUserId,date){
 return 'onboarding_'+createHash('sha256').update(JSON.stringify(['onboarding_v1',clientId,parentUserId,date])).digest('hex').slice(0,52);
}
function configuration(env){
 if(String(env.ROUTINE_ONBOARDING_ENABLED||'false').trim().toLowerCase()!=='true')return null;
 return credentialConfiguration(env);
}
function credentialConfiguration(env){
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
async function initializeTherapyV1({clientId,parentUserId,date,minimalData},{env=process.env,post}={}){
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
function v2Enabled(env=process.env){return String(env.ROUTINE_ONBOARDING_V2_ENABLED||'false').trim().toLowerCase()==='true';}
async function initializeTherapyV2({clientId,parentUserId,date},{env=process.env,get,post}={}){
 let request=null;
 const pending=(state,reason,next_action)=>pendingTherapyOutcomeV2({state,reason,next_action,clientId,parentUserId,date,
  operationId:request?.operation_id||null,catalogRevision:request?.catalog_revision||null});
 const cfg=credentialConfiguration(env);
 if(!cfg||typeof get!=='function'||typeof post!=='function')return pending('retryable_error','ONBOARDING_CONFIGURATION_UNAVAILABLE','contact_support');
 if(!positive(clientId)||!positive(parentUserId)||!parseDate(date))return pending('pending_profile_data','INVALID_ONBOARDING_SCOPE','review_profile_data');
 const options={timeout:8000,maxRedirects:0,maxContentLength:1024*1024,
  headers:{Authorization:'Bearer '+cfg.token,'Content-Type':'application/json'},validateStatus:()=>true};
 let catalog;
 try{
  const response=await get(cfg.origin+'/api/v2/therapy-master',options);
  if(!response||!Number.isInteger(response.status)||response.status<200||response.status>=300)return pending('retryable_error','MASTER_UNAVAILABLE','retry_same_operation');
  catalog=loadCatalog(response.data);
  request=nativeOnboardingRequest({clientId,parentUserId,date,catalogRevision:catalog.revision});
 }catch{return pending('retryable_error','MASTER_UNAVAILABLE','retry_same_operation');}
 try{
  // No clinical data, fallback therapy or legacy IDs cross this boundary. The
  // writer reads the committed profile and applies its single master/policy.
  const response=await post(cfg.origin+'/api/v2/onboarding',request,options);
  if(!response||!Number.isInteger(response.status)||response.status<200||response.status>=600||
    (response.status>=300&&response.status<400))return pending('needs_reconciliation','ONBOARDING_HTTP_FAILURE','reconcile_same_operation');
  if(response.data?.status==='pending')return therapyOutcomeV2(response.data,request,catalog);
  if(response.status>=300)return pending('needs_reconciliation','ONBOARDING_HTTP_FAILURE','reconcile_same_operation');
  try{return therapyOutcomeV2(response.data,request,catalog);}
  catch{return pending('needs_reconciliation','ONBOARDING_RECEIPT_INVALID','reconcile_same_operation');}
 }catch{return pending('needs_reconciliation','ONBOARDING_OUTCOME_UNCONFIRMED','reconcile_same_operation');}
}
async function initializeTherapy(input,options={}){
 // V2 is an independent gate. Once selected it can never downgrade to V1.
 return v2Enabled(options.env||process.env)?initializeTherapyV2(input,options):initializeTherapyV1(input,options);
}
module.exports={initializeTherapy,initializeTherapyV1,initializeTherapyV2,operationId,configuration,confirmed,v2Enabled};
