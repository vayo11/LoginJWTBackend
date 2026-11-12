'use strict';
// Read-only projection. Authority is the existing DB master, never a local list.
const {createHash}=require('node:crypto');
const NAMESPACE='autismo_amigo.therapy.v2';
const MASTER_SQL='SELECT id,codigo,nombre,is_active,tipo_concepto,estado_revision_semantica FROM enfoques_terapeuticos ORDER BY codigo';
const TYPES=new Set(['approach','therapy_category','discipline','program','technique','unclassified']);
const REVIEW_STATES=new Set(['pending','preserved_source','reviewed','retired']);
const positive=n=>Number.isSafeInteger(n)&&n>0;
const object=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const text=(v,max=100)=>typeof v==='string'&&v.length>0&&v.trim()===v&&[...v].length<=max;
const own=(o,key)=>Object.prototype.hasOwnProperty.call(o,key);
const code=v=>typeof v==='string'&&/^[A-Z][A-Z0-9_]{0,19}$/.test(v);
const revision=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
function parseDetails(raw){
 if(raw===null||raw===undefined||raw==='')return {};
 if(object(raw))return raw;
 if(typeof raw==='string'){try{const p=JSON.parse(raw);if(object(p))return p;}catch{}}
 throw Error('PROFILE_DETAILS_INVALID');
}
function canonicalJson(value){
 if(Array.isArray(value))return '['+value.map(canonicalJson).join(',')+']';
 if(object(value))return '{'+Object.keys(value).sort().map(k=>JSON.stringify(k)+':'+canonicalJson(value[k])).join(',')+'}';
 return JSON.stringify(value);
}
function snapshot(rows){
 if(!Array.isArray(rows)||!rows.length)throw Error('MASTER_EMPTY');
 const seenCodes=new Set(),seenIds=new Set();
 const concepts=rows.map(r=>{
  if(!object(r)||!positive(r.id)||seenIds.has(r.id)||!code(r.codigo)||seenCodes.has(r.codigo)||!text(r.nombre)||
   ![0,1].includes(r.is_active)||!TYPES.has(r.tipo_concepto)||!REVIEW_STATES.has(r.estado_revision_semantica))throw Error('MASTER_CONCEPT_INVALID');
  seenIds.add(r.id);seenCodes.add(r.codigo);
  return {storage_id:r.id,code:r.codigo,label:r.nombre,concept_type:r.tipo_concepto,
   lifecycle:r.is_active===1?'active':'retired',semantic_review_status:r.estado_revision_semantica};
 }).sort((a,b)=>a.code<b.code?-1:a.code>b.code?1:0);
 const catalogRevision=createHash('sha256').update(canonicalJson(concepts),'utf8').digest('hex');
 return {revision:catalogRevision,byCode:new Map(concepts.map(c=>[c.code,c]))};
}
function base(state,reason=null){return {read_contract_version:2,read_only:true,state,reason,therapy:null,
 assignment_committed:false,assignment_revision:null,assignment_catalog_revision:null,current_catalog_revision:null,historical_assignment:null,legacy:null};}
function historical(marker){
 if(!object(marker)||marker.namespace!==NAMESPACE||!code(marker.code))return null;
 return {historical:true,namespace:NAMESPACE,code:marker.code,label:text(marker.label)?marker.label:null,
  concept_type:TYPES.has(marker.concept_type)?marker.concept_type:null,
  catalog_revision:revision(marker.catalog_revision)?marker.catalog_revision:null,
  assignment_revision:positive(marker.assignment_revision)?marker.assignment_revision:null};
}
function legacyProjection(details){
 const hasId=own(details,'therapy_id')&&![null,'','null',undefined].includes(details.therapy_id);
 const hasMarker=own(details,'therapy_identity')&&details.therapy_identity!==null;
 if(!hasId&&!hasMarker)return base('not_assigned','NO_RECORDED_ASSIGNMENT');
 const m=details.therapy_identity;
 const known=object(m)&&['legacy_therapy_v1','enfoques_terapeuticos_v1'].includes(m.namespace);
 // Recorded historical strings only. Never look up a v1 integer in the v2 master.
 return {...base('legacy_readonly','LEGACY_ASSIGNMENT_NOT_MIGRATED'),legacy:{historical:true,read_only:true,
  namespace:known?m.namespace:null,label:known&&text(m.label)?m.label:null,code:known&&code(m.code)?m.code:null,
  identity_resolved:false}};
}
function createTherapyAssignmentReader(db){
 let masterPromise;
 function master(){if(!masterPromise)masterPromise=Promise.resolve().then(()=>db.query(MASTER_SQL)).then(([rows])=>snapshot(rows));return masterPromise;}
 return async function read(rawDetails,childId){
  let details;try{details=parseDetails(rawDetails);}catch{return base('needs_reconciliation','PROFILE_DETAILS_INVALID');}
  if(!own(details,'therapy_assignment_v2'))return legacyProjection(details);
  const a=details.therapy_assignment_v2;
  let validNative=false;
  const pending=(reason,currentRevision=null)=>({...base('needs_reconciliation',reason),assignment_committed:validNative,assignment_revision:validNative?a.assignment_revision:null,current_catalog_revision:currentRevision,assignment_catalog_revision:validNative?a.catalog_revision:null,
   historical_assignment:validNative?historical(a):null});
  const child=typeof childId==='string'&&/^[1-9]\d*$/.test(childId)?Number(childId):childId;
  if(!object(a)||a.contract_version!==2||a.namespace!==NAMESPACE||a.assignment_committed!==true||a.planning_only!==false||
   !positive(child)||a.client_profile_id!==child||!positive(a.assignment_revision)||!revision(a.catalog_revision)||!code(a.code)||
   !text(a.label)||!TYPES.has(a.concept_type)||['id','therapy_id','input_id','canonical_catalog_id','original_legacy_id'].some(k=>own(a,k)))
   return pending('NATIVE_ASSIGNMENT_INVALID');
  validNative=true;
  let m;try{m=await master();}catch{return pending('MASTER_UNAVAILABLE');}
  const current=m.byCode.get(a.code);
  if(!current)return pending('MASTER_CODE_ABSENT',m.revision);
  if(current.lifecycle!=='active')return pending('MASTER_CODE_RETIRED',m.revision);
  if(a.concept_type!==current.concept_type)return pending('MASTER_CONCEPT_TYPE_CHANGED',m.revision);
  if(a.catalog_revision===m.revision&&a.label!==current.label)return pending('MASTER_IDENTITY_MISMATCH',m.revision);
  return {...base('assigned'),assignment_committed:true,assignment_revision:a.assignment_revision,assignment_catalog_revision:a.catalog_revision,current_catalog_revision:m.revision,
   historical_assignment:a.catalog_revision!==m.revision||a.label!==current.label?historical(a):null,
   therapy:{contract_version:2,namespace:NAMESPACE,code:current.code,label:current.label,concept_type:current.concept_type,
    lifecycle:current.lifecycle,semantic_review_status:current.semantic_review_status,catalog_revision:m.revision}};
 };
}
module.exports={NAMESPACE,MASTER_SQL,canonicalJson,snapshot,createTherapyAssignmentReader};
