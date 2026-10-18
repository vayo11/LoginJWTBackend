const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const {therapyOutcome} = require('../utils/therapyOutcome');
const success = {status:'success',terapia:{id:7,nombre:'ABA',codigo:'ABA',namespace:'enfoques_terapeuticos_v1'},actividades:[],confianza:0};
test('verified explicit catalog therapy only, confidence zero preserved',()=>{
 assert.equal(therapyOutcome(success).therapy_status,'ready');assert.equal(therapyOutcome(success).confianza,0);
 for(const data of [null,{}, {...success,status:'error'}, {...success,error:'DOB_INVALID'}, {...success,terapia:{id:1,nombre:'ABA'}}, {...success,terapia:null}]) {
  const result=therapyOutcome(data);assert.equal(result.therapy_status,'pending_review');assert.equal(result.terapia,null);assert.deepEqual(result.actividades,[]);assert.equal(result.confianza,null);
 }
});
function load(post, trace) {
 const conn={async beginTransaction(){},async commit(){trace.commits++;},async rollback(){trace.rollbacks++;},release(){},
  async execute(sql,params){trace.sql.push(sql);if(sql.includes('FROM subscriptions'))return [[{estado:'activa',start_date:'2026-10-17',end_date:trace.nullEnd?null:'2026-11-16'}]];if(sql.includes('INSERT INTO client_profiles'))return [{insertId:42}];return [[]];}};
 const sandbox={exports:{},console:{log(){},warn(){},error(){}},process:{env:{}},require(name){
  if(name==='../services/subscriptionValidity')return {...require('../services/subscriptionValidity'),requestDay:()=> '2026-10-17'};
  if(name==='../utils/age')return {...require('../utils/age'),limaDate:()=> '2026-10-17'};
  if(name==='../utils/therapyOutcome')return {therapyOutcome};
  if(name==='../services/onboardingGateway')return {initializeTherapy:(args,opts)=>require('../services/onboardingGateway').initializeTherapy(args,{...opts,env:{ROUTINE_ONBOARDING_ENABLED:'true',ROUTINE_ONBOARDING_TOKEN:'offline-onboarding-fixture-0000000000'}})};
  if(name==='../config/db')return {async getConnection(){return conn;}};
  if(name==='axios')return {post};
  if(name==='jsonwebtoken')return {sign:()=> 'synthetic-token'};
  if(name==='../services/sessionVersion')return {fromClaims:()=>1};
  if(name==='../services/locationCatalog')return {LocationError:class extends Error{}};
  if(name==='google-auth-library')return {OAuth2Client:class{}};
  if(name==='@azure/storage-blob')return {BlobServiceClient:{fromConnectionString:()=>({getContainerClient:()=>({})})}};
  return {};
 }};
 vm.runInNewContext(fs.readFileSync(require.resolve('../controllers/auth.controller'),'utf8'),sandbox);return sandbox.exports;
}
for(const scenario of ['422','503','timeout','http200_error','success','null_date'])test('profile stays created; clinical result '+scenario,async()=>{
 const trace={commits:0,rollbacks:0,sql:[],nullEnd:scenario==='null_date'};
 const api=load(async(url,payload)=>{
  assert.equal(trace.commits,1);assert.equal(payload.parent_user_id,1);assert.equal(payload.client_id,42);assert.equal(payload.forzar,false);assert.equal(payload.onboarding_contract_version,1);assert.equal(payload.minimal_data.age_years,0);assert.equal(payload.minimal_data.age_as_of,'2026-10-17');assert.ok(!('age' in payload.minimal_data));
  if(scenario==='success')return {status:200,data:{...success,onboarding_contract_version:1,operation_id:payload.operation_id,revision:1,client_profile_id:42,actividades:[{id:24}],rutinas_registradas:[{rutina_id:71,activity_id:24}],therapy_identity:{namespace:'legacy_therapy_v1',input_id:1,canonical_catalog_id:7,code:'ABA'}}};
  if(scenario==='http200_error')return {data:{status:'error',error:'NO_ACTIVITIES'}};
  const e=Error('synthetic');e.response={status:Number(scenario)};throw e;
 },trace);
 const res={status(n){this.statusCode=n;return this;},json(data){this.body=data;}};
 await api.createQuickProfile({user:{id:1,email:'synthetic@example.invalid'},body:{parent_user_id:999,client_id:999,operation_id:'injected',nombre:'Synthetic',nombrePaciente:'Synthetic',fechaNacimiento:'2026-10-17',age_years:0,age_unit:'years',age_contract_version:2,age_as_of:'2026-10-17'}},res);
 assert.equal(res.body.success,true);assert.equal(res.body.clientId,42);assert.equal(res.body.token,'synthetic-token');assert.equal(trace.commits,1);assert.equal(trace.rollbacks,0);
 assert.equal(res.body.subscription.validityContractVersion,2);assert.equal(res.body.subscription.status,scenario==='null_date'?'none':'active');assert.equal(res.body.subscription.expiresOn,scenario==='null_date'?null:'2026-11-16');
 assert.equal(res.body.therapy_status,scenario==='success'?'ready':'pending_review');
 if(scenario!=='success'){assert.equal(res.body.terapia,null);assert.match(res.body.message,/no necesitas repetir/);assert.doesNotMatch(res.body.message,/está lista/);assert.equal(res.body.confianza,null);}
});
