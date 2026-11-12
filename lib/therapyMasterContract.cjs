'use strict';
// Generic contract consumers only. No local therapy catalog or historical ID map.
const NAMESPACE='autismo_amigo.therapy.v2';
const positive=v=>Number.isSafeInteger(v)&&v>0;
const nonempty=v=>typeof v==='string'&&v.trim()===v&&v.length>0;
function fail(code){throw new Error(code);}
function loadCatalog(data){
 if(data?.contract_version!==2||data.namespace!==NAMESPACE||typeof data.catalog_revision!=='string'||!/^[a-f0-9]{64}$/.test(data.catalog_revision)||!Array.isArray(data.concepts)||!data.concepts.length)fail('MASTER_CONTRACT_INVALID');
 const revision=data.catalog_revision;
 const byCode=new Map();
 for(const entry of data.concepts){
  if(!entry||typeof entry.code!=='string'||!/^[A-Z][A-Z0-9_]{0,19}$/.test(entry.code)||!nonempty(entry.label)||Array.from(entry.label).length>100||!nonempty(entry.concept_type)||!['active','retired'].includes(entry.lifecycle)||byCode.has(entry.code))fail('MASTER_CONCEPT_INVALID');
  byCode.set(entry.code,Object.freeze({...entry}));
 }
 // The Map is captured, not exported. Catalog is fetched, revision-pinned, never hardcoded.
 return Object.freeze({
  revision,
  concepts:()=>Array.from(byCode.values()),
  identity(value){
   if(!value||value.contract_version!==2||value.namespace!==NAMESPACE||value.catalog_revision!==revision||typeof value.code!=='string')fail('THERAPY_IDENTITY_INVALID');
   for(const field of ['id','therapy_id','input_id','canonical_catalog_id','original_legacy_id'])if(field in value)fail('AMBIGUOUS_ID_FORBIDDEN');
   const found=byCode.get(value.code);
   if(!found||found.lifecycle!=='active'||value.label!==found.label||value.concept_type!==found.concept_type)fail('MASTER_IDENTITY_MISMATCH');
   return Object.freeze({contract_version:2,namespace:NAMESPACE,catalog_revision:revision,code:found.code,label:found.label,concept_type:found.concept_type});
  }
 });
}
function readOnboardingPreview(data,request,catalog){
 if(data?.contract_version!==2||data.onboarding_contract_version!==2||data.namespace!==NAMESPACE||data.catalog_revision!==catalog.revision||
    request.catalog_revision!==catalog.revision||request.onboarding_contract_version!==2||data.client_profile_id!==request.client_id||data.operation_id!==request.operation_id||
    data.planning_only!==true||data.assignment_committed!==false||data.routine_committed!==false)fail('ONBOARDING_PREVIEW_INVALID');
 if(data.status==='review_required'){
  if(data.therapy!==null||!nonempty(data.reason_code))fail('REVIEW_OUTCOME_INVALID');
  return Object.freeze({therapy_status:'pending_review',therapy:null,reason_code:data.reason_code,catalog_revision:catalog.revision,committed:false});
 }
 if(data.status!=='candidate')fail('ONBOARDING_PREVIEW_INVALID');
 return Object.freeze({therapy_status:'candidate_only',therapy:catalog.identity(data.therapy),catalog_revision:catalog.revision,committed:false});
}
function readCommittedReceipt(data,request,catalog){
 // Local runtime adapter: accept only the atomic writer's scoped durable receipt.
 if(!matchesScope(data,request,catalog)||data.error||data.planning_only!==false||
    data.onboarding_state!=='complete'||data.profile_saved!==true||
    data.assignment_committed!==true||data.routine_committed!==true||data.status!=='committed'||
    !nonempty(data.policy_version)||!/^([a-f0-9]{64})$/.test(data.policy_sha256)||
    !positive(data.assignment_revision)||!positive(data.routine_revision)||
    !Array.isArray(data.routine_ids)||!data.routine_ids.length||!data.routine_ids.every(positive)||
    new Set(data.routine_ids).size!==data.routine_ids.length)fail('COMMITTED_RECEIPT_REQUIRED');
 return Object.freeze({onboarding_contract_version:2,status:'committed',onboarding_state:'complete',
  profile_saved:true,assignment_committed:true,routine_committed:true,
  client_profile_id:request.client_id,parent_user_id:request.parent_user_id,fecha:request.fecha,
  operation_id:request.operation_id,therapy_status:'assigned',therapy:catalog.identity(data.therapy),
  catalog_revision:catalog.revision,policy_version:data.policy_version,policy_sha256:data.policy_sha256,
  assignment_revision:data.assignment_revision,routine_revision:data.routine_revision,
  routine_ids:Object.freeze([...data.routine_ids]),committed:true});
}
function matchesScope(data,request,catalog){
 return data?.contract_version===2&&data.namespace===NAMESPACE&&data.catalog_revision===catalog.revision&&
  request.catalog_revision===catalog.revision&&request.onboarding_contract_version===2&&data.onboarding_contract_version===2&&
  positive(request.client_id)&&positive(request.parent_user_id)&&nonempty(request.operation_id)&&nonempty(request.fecha)&&
  data.client_profile_id===request.client_id&&data.parent_user_id===request.parent_user_id&&
  data.fecha===request.fecha&&data.operation_id===request.operation_id;
}
const PENDING_STATES=Object.freeze(['pending_profile_data','pending_activity_review','pending_assignment','retryable_error','needs_reconciliation']);
function pendingFields(data){
 const fields=data.missing_fields??[],required=data.required_risk_inputs??[];
 if(!Array.isArray(fields)||fields.length>16||!Array.isArray(required)||required.length>16||
    !required.every(x=>typeof x==='string'&&/^[a-z_]{1,64}$/.test(x)))fail('PENDING_FIELDS_INVALID');
 const safe=fields.map(x=>{
  if(!x||typeof x!=='object'||typeof x.key!=='string'||!/^[a-z_]{1,64}$/.test(x.key)||
     typeof x.source_path!=='string'||!/^[a-z_.]{1,100}$/.test(x.source_path)||
     typeof x.label!=='string'||!x.label.trim()||[...x.label].length>120||
     x.reason!=='not_reported_or_unrecognized'||!Array.isArray(x.accepted_values)||
     x.accepted_values.length!==2||x.accepted_values[0]!==true||x.accepted_values[1]!==false)fail('PENDING_FIELDS_INVALID');
  return Object.freeze({key:x.key,source_path:x.source_path,label:x.label,reason:x.reason,accepted_values:Object.freeze([true,false])});
 });
 return {required_risk_inputs:Object.freeze([...required]),missing_fields:Object.freeze(safe)};
}
function readPendingReceipt(data,request,catalog){
 if(!matchesScope(data,request,catalog)||data.status!=='pending'||!PENDING_STATES.includes(data.onboarding_state)||
    data.profile_saved!==true||data.assignment_committed!==false||data.routine_committed!==false||
    typeof data.state_persisted!=='boolean'||
    !nonempty(data.reason)||!nonempty(data.next_action)||(data.therapy!==undefined&&data.therapy!==null)||
    (data.routine_ids!==undefined&&(!Array.isArray(data.routine_ids)||data.routine_ids.length!==0)))fail('PENDING_RECEIPT_REQUIRED');
 return Object.freeze({onboarding_contract_version:2,status:'pending',onboarding_state:data.onboarding_state,
  profile_saved:true,assignment_committed:false,routine_committed:false,
  client_profile_id:request.client_id,parent_user_id:request.parent_user_id,fecha:request.fecha,
  operation_id:request.operation_id,catalog_revision:catalog.revision,therapy_status:'pending_review',
  therapy:null,reason:data.reason,next_action:data.next_action,state_persisted:data.state_persisted,
  routine_ids:Object.freeze([]),committed:false,...pendingFields(data)});
}
module.exports={NAMESPACE,loadCatalog,readOnboardingPreview,readCommittedReceipt,readPendingReceipt,PENDING_STATES};
