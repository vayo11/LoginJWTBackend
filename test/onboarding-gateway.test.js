'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const {initializeTherapy,operationId}=require('../services/onboardingGateway');
const env={ROUTINE_ONBOARDING_ENABLED:'true',ROUTINE_ONBOARDING_TOKEN:'offline-onboarding-fixture-0000000000',ROUTINE_ONBOARDING_ORIGIN:'https://ia.example.invalid'};
const input={clientId:42,parentUserId:1,date:'2026-10-17',minimalData:{age_contract_version:2,age_unit:'years',age_as_of:'2026-10-17',fecha_nacimiento:'2020-01-01'}};
function response(payload){return {status:200,data:{status:'success',onboarding_contract_version:1,client_profile_id:42,operation_id:payload.operation_id,revision:1,replayed:false,terapia:{id:7,codigo:'ABA',nombre:'Fixture',namespace:'enfoques_terapeuticos_v1'},therapy_identity:{input_id:1,namespace:'legacy_therapy_v1',canonical_catalog_id:7,code:'ABA'},actividades:[{id:24}],rutinas_registradas:[{activity_id:24,rutina_id:71}],confianza:0}};}
test('default disabled, missing/short/shared token, bad origin do not call HTTP',async()=>{
 for(const config of [{},{...env,ROUTINE_ONBOARDING_ENABLED:'false'},{...env,ROUTINE_ONBOARDING_TOKEN:''},{...env,ROUTINE_ONBOARDING_TOKEN:'short'},{...env,ROUTINE_JOB_TOKEN:env.ROUTINE_ONBOARDING_TOKEN},{...env,ROUTINE_ACTIVITIES_TOKEN:env.ROUTINE_ONBOARDING_TOKEN},{...env,ROUTINE_ONBOARDING_ORIGIN:'http://ia.invalid'},{...env,ROUTINE_ONBOARDING_ORIGIN:'https://user:secret@ia.invalid/'},{...env,ROUTINE_ONBOARDING_ORIGIN:'https://ia.invalid/path'}]){
  let calls=0;const result=await initializeTherapy(input,{env:config,post:()=>{calls++;throw Error('NO HTTP');}});assert.equal(result.therapy_status,'pending_review');assert.equal(calls,0);
 }
});
test('server-scoped owner, stable operation, v2 day, distinct token, no redirects',async()=>{
 const calls=[];const post=async(url,payload,options)=>{calls.push({url,payload,options});return response(payload);};
 const a=await initializeTherapy(input,{env,post}),b=await initializeTherapy(input,{env,post});
 assert.equal(a.therapy_status,'ready');assert.equal(b.therapy_status,'ready');assert.equal(a.confianza,0);
 assert.equal(calls[0].url,'https://ia.example.invalid/api/asignar-terapia-minima');assert.deepEqual(calls[0].payload,calls[1].payload);
 const body=calls[0].payload;assert.equal(body.parent_user_id,1);assert.equal(body.client_id,42);assert.equal(body.fecha,input.date);assert.equal(body.forzar,false);assert.equal(body.onboarding_contract_version,1);
 assert.match(body.operation_id,/^[A-Za-z0-9_-]{1,64}$/);assert.notEqual(body.operation_id,operationId(42,2,input.date));assert.notEqual(body.operation_id,operationId(42,1,'2026-10-18'));
 assert.equal(calls[0].options.headers.Authorization,'Bearer '+env.ROUTINE_ONBOARDING_TOKEN);assert.equal(calls[0].options.maxRedirects,0);assert.equal(calls[0].options.timeout,8000);
});
test('abstention, timeout, auth, conflict, redirects and malformed success stay pending',async()=>{
 const variants=[r=>({...r,status:302}),r=>({...r,status:401}),r=>({...r,status:409}),r=>({...r,status:422}),r=>({...r,status:503}),r=>({...r,data:{status:'error',error:'NO_ACTIVITIES'}}),r=>({...r,data:{...r.data,operation_id:'wrong'}}),r=>({...r,data:{...r.data,client_profile_id:99}}),r=>({...r,data:{...r.data,revision:0}}),r=>({...r,data:{...r.data,actividades:[]}}),r=>({...r,data:{...r.data,rutinas_registradas:[]}}),r=>({...r,data:{...r.data,therapy_identity:{...r.data.therapy_identity,canonical_catalog_id:13}}})];
 for(const modify of variants){let calls=0;const result=await initializeTherapy(input,{env,post:async(u,p)=>{calls++;return modify(response(p));}});assert.equal(result.therapy_status,'pending_review');assert.equal(result.terapia,null);assert.equal(calls,1);}
 let calls=0;const result=await initializeTherapy(input,{env,post:async()=>{calls++;throw Error('timeout');}});assert.equal(result.therapy_status,'pending_review');assert.equal(calls,1);
});
test('committed replay is accepted only with same strong contract',async()=>{
 const result=await initializeTherapy(input,{env,post:async(u,p)=>{const r=response(p);r.data.replayed=true;return r;}});assert.equal(result.therapy_status,'ready');
});
test('invalid server inputs do not call HTTP',async()=>{
 for(const value of [{...input,parentUserId:'1'},{...input,parentUserId:0},{...input,clientId:-1},{...input,date:'2026-10-18'},{...input,minimalData:{}}]){
  let calls=0;const r=await initializeTherapy(value,{env,post:()=>{calls++;}});assert.equal(calls,0);assert.equal(r.therapy_status,'pending_review');
 }
});
test('controller preserves commit-before-onboarding, JWT owner and closes recalculation caller',()=>{
 const source=fs.readFileSync(require.resolve('../controllers/auth.controller'),'utf8');
 const quick=source.slice(source.indexOf('const terapiaData = await initializeTherapy'));
 assert.match(quick,/clientId, parentUserId: req\.user\.id, date: ageAsOf/);
 assert.doesNotMatch(source,/api\/recalcular-terapia/);assert.match(source,/recalculo: false/);assert.match(source,/therapy_status: 'pending_review'/);
});
