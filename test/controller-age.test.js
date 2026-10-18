const test=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const age=require('../utils/age');
function load(db) {
 const sandbox={exports:{},console:{log(){},warn(){},error(){}},process:{env:{}},require(name){
  if(name==='../services/subscriptionValidity')return {...require('../services/subscriptionValidity'),requestDay:()=> '2026-10-17'};
  if(name==='../utils/therapyOutcome') return require('../utils/therapyOutcome');
  if(name==='../utils/age') return {...age,limaDate:()=> '2026-10-17'};
  if(name==='../config/db') return db;
  if(name==='google-auth-library') return {OAuth2Client:class {}};
  if(name==='@azure/storage-blob') return {BlobServiceClient:{fromConnectionString:()=>({getContainerClient:()=>({})})}};
  return {};
 }};
 vm.runInNewContext(fs.readFileSync(require.resolve('../controllers/auth.controller'),'utf8'),sandbox);
 return sandbox.exports;
}
for(const dob of ['2019-04-17','2026-10-17',null,'2027-01-01']) test(`children DOB ${dob}, never cached 90 years`,async()=>{
 const api=load({query:async()=>[[{id:1,birth_date_iso:dob,edad_cronologica_meses:90,detalles:{diagnosis_age:18}}]]});
 let response;const res={status(){return this;},json(body){response=body;}};
 await api.children({user:{id:1}},res);
 assert.equal(response.success,true);
 const child=response.children[0];
 assert.equal(child.age_years,age.ageFields(dob,'2026-10-17').age_years);
 assert.equal(child.age,child.age_years);assert.equal(child.edad_diagnostico,18);
 assert.equal(child.age_as_of,'2026-10-17');assert.equal(child.age_unit,'years');
 assert.equal(Object.hasOwn(child,'fecha_nacimiento'),false);
});
for(const body of [{},{fechaNacimiento:'2027-01-01'},{fechaNacimiento:'2020-01-01',age_contract_version:2,age_years:90,age_unit:'years'}]) test('invalid registration rejected before any DB write',async()=>{
 let called=false;const api=load({getConnection(){called=true;throw Error('Must not access DB');}});
 let response;const res={status(code){this.code=code;return this;},json(body){response=body;}};
 await api.createQuickProfile({user:{id:1},body},res);
 assert.equal(res.code,400);assert.equal(response.success,false);assert.equal(called,false);
});
test('registration source and IA payload regression guards',()=>{
 const source=fs.readFileSync(require.resolve('../controllers/auth.controller'),'utf8');
 assert.ok(!source.includes('age: parseInt(edad)'));
 assert.ok(source.includes('nombrePaciente, edadCronologicaMeses, fechaNacimiento'));
 assert.ok(source.includes('age_years: checkedAge.fields.age_years'));
 assert.ok(source.includes('fecha_nacimiento: fechaNacimiento'));
});
