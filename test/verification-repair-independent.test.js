'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function load(file,modules,extra={}) {
 const module={exports:{}};
 vm.runInNewContext(fs.readFileSync(path.join(__dirname,'..',file),'utf8'),{
  module,exports:module.exports,Buffer,Date,setTimeout,clearTimeout,process:{env:{JWT_SECRET:'synthetic-only'}},console:{log(){},warn(){},error(){}},
  require(id){assert.ok(Object.hasOwn(modules,id),'Unmodeled dependency '+id);return modules[id];},...extra,
 },{filename:file});return module.exports;
}
function response(){return{statusCode:200,status(n){this.statusCode=n;return this;},json(body){this.body=body;return this;}};}
function fixture() {
 const state={users:[],mail:[],sql:[],tokens:new Map(),subscriptions:[],hashes:[],compares:[],mailFailure:false,dbFailure:false,mailHook:null,failSql:null};
 const hash=password=>'synthetic-hash:'+password;
 let nextId=1,otp=120000;
 const mutexes=new Map();
 async function acquire(key){const before=mutexes.get(key)||Promise.resolve();let release;const tail=new Promise(r=>release=r);mutexes.set(key,tail);await before;return()=>{release();if(mutexes.get(key)===tail)mutexes.delete(key);};}
 const clone=user=>({...user,metadata:JSON.stringify(user.metadata)});
 async function query(raw,p=[],transaction=false){
  const q=raw.trim().replace(/\s+/g,' ');state.sql.push({q,p:[...p],transaction});
  if(state.dbFailure || state.failSql?.(q,p))throw Error('synthetic private SQL error');
  if(q.startsWith('SELECT CAST(id AS CHAR) AS id, CAST(metadata AS CHAR) AS metadata FROM users')){assert.equal(transaction,true);assert.match(q,/FOR UPDATE$/);return[state.users.filter(u=>String(u.id)===String(p[0])).map(clone)];}
  if(q === 'SELECT * FROM users WHERE id = ? FOR UPDATE'){assert.equal(transaction,true);return[state.users.filter(u=>u.id===p[0]).map(clone)];}
  if(q.startsWith('SELECT GET_LOCK'))return [[{acquired:1}]];
  if(q.startsWith('SELECT RELEASE_LOCK'))return [[{released:1}]];
  if(q === 'SELECT id FROM users WHERE LOWER(email) = ?')return[state.users.filter(u=>u.email.toLowerCase()===p[0]).map(u=>({id:u.id}))];
  if(q.startsWith('SELECT id, email, name, password')){assert.match(q,/FOR UPDATE$/);assert.equal(transaction,true);return[state.users.filter(u=>u.id===p[0]).map(clone)];}
  if(q.startsWith('SELECT id, email, status'))return[state.users.filter(u=>u.id===p[0]).map(clone)];
  if(q.startsWith('SELECT * FROM users WHERE email = ? AND status'))return[state.users.filter(u=>u.email===p[0]&&u.status===p[1]&&u.is_verified===1).map(clone)];
  if(q.startsWith('SELECT * FROM users WHERE LOWER(email)'))return[state.users.filter(u=>u.email.toLowerCase()===p[0]).map(clone)];
  if(q.startsWith('SELECT s.*'))return[state.subscriptions.filter(s=>s.user_id===p[0])];
  if(q.startsWith('SELECT id, assigned_therapist_id'))return[[]];
  if(q.startsWith('SELECT id FROM subscription_plans'))return[[{id:1}]];
  assert.equal(transaction,true,'every authentication write requires transaction');
  if(q.startsWith('INSERT INTO users')){const[email,name,password,status,user_type,is_verified,metadata]=p;const id=nextId++;state.users.push({id,email,name,password,status,user_type,is_verified,metadata:JSON.parse(metadata)});return[{insertId:id}];}
  if(q.startsWith('INSERT INTO userroles'))return[{affectedRows:1}];
  if(q.startsWith('INSERT INTO subscriptions')){state.subscriptions.push({user_id:p[0],estado:'trial',fecha_fin:p[2]});return[{affectedRows:1}];}
  const u=state.users.find(u=>u.id===p.at(-1));assert.ok(u,'write targets known user');
  if(q.includes("'$.auth_challenges', COALESCE")){u.metadata.auth_challenges ||= {};return[{affectedRows:1}];}
  if(q.includes("?, JSON_EXTRACT(?, '$')")){assert.match(p[0],/^\$\.auth_challenges\.(email_verification|password_reset|social_link)$/);u.metadata.auth_challenges[p[0].split('.').at(-1)]=JSON.parse(p[1]);return[{affectedRows:1}];}
  if(q.includes("'$.auth_session_version', ?")){u.metadata.auth_session_version=p[0];return[{affectedRows:1}];}
  if(q.startsWith('UPDATE users SET metadata = JSON_MERGE_PATCH')){Object.assign(u.metadata,JSON.parse(p[0]));return[{affectedRows:1}];}
  if(q.startsWith('UPDATE users SET password')){u.password=p[0];if(q.includes('is_verified = 1')){u.is_verified=1;u.status=p[1];}return[{affectedRows:1}];}
  throw Error('Unmodeled SQL '+q);
 }
 const pool={execute:query,query,async getConnection(){
  let active=false;const advisory=new Map(),rows=new Map(),undo=new Map(),created=new Set();let subscriptions=[];
  const unlockRows=()=>{for(const release of rows.values())release();rows.clear();};
  return{async beginTransaction(){assert.equal(active,false);active=true;undo.clear();created.clear();subscriptions=structuredClone(state.subscriptions);},
   async query(q,p=[]){return this.execute(q,p);},
   async execute(q,p=[]){
    if(q.includes('GET_LOCK')){advisory.set(p[0],await acquire('identity:'+p[0]));return query(q,p,active);}
    if(q.includes('RELEASE_LOCK')){assert.ok(advisory.has(p[0]));advisory.get(p[0])();advisory.delete(p[0]);return query(q,p,active);}
    if(q.includes('FOR UPDATE')){assert.match(q,/WHERE id = \? FOR UPDATE$/);assert.equal(active,true);if(!rows.has(p[0])){rows.set(p[0],await acquire('user:'+p[0]));const current=state.users.find(u=>u.id===p[0]);undo.set(p[0],current?structuredClone(current):null);}}
    const result=await query(q,p,active);
    if(q.startsWith('INSERT INTO users')){assert.ok(advisory.size>0,'creation requires a held identity lock');created.add(result[0].insertId);}
    return result;
   },async commit(){assert.equal(active,true);active=false;unlockRows();},
   async rollback(){if(active){for(const[id,original]of undo){const index=state.users.findIndex(u=>u.id===id);if(original&&index>=0)state.users[index]=original;}state.users=state.users.filter(u=>!created.has(u.id));state.subscriptions=state.subscriptions.filter(s=>!undo.has(s.user_id)).concat(subscriptions.filter(s=>undo.has(s.user_id)));active=false;unlockRows();}},
   release(){assert.equal(active,false);assert.equal(advisory.size,0);},destroy(){active=false;unlockRows();for(const release of advisory.values())release();advisory.clear();},
  };
 }};
 const jwt={sign(claims,secret,options){const token='synthetic-'+state.tokens.size;state.tokens.set(token,{claims:{...claims},options});return token;},verify(token,secret,options){assert.deepEqual([...options.algorithms],['HS256']);if(!state.tokens.has(token))throw Error('bad token');return state.tokens.get(token).claims;}};
 const helperDependencies={'node:crypto':require('node:crypto'),'../config/jwt':{jwtSecret:'synthetic-only'}};
 const services={'../services/emailVerification':load('services/emailVerification.js',helperDependencies),'../services/identityLock':load('services/identityLock.js',helperDependencies),'../utils/codeGenerator':{generateOTP(){throw Error('Legacy OTP helper must not be used');}}};
 const modules={'../services/sessionVersion':require('../services/sessionVersion'),...services,jsonwebtoken:jwt,bcryptjs:{hash:async(p,cost)=>{state.hashes.push({p,cost});return hash(p);},compare:async(p,h)=>{state.compares.push({p,h});return hash(p)===h;}},'../config/db':pool,'../config/jwt':{jwtSecret:'synthetic-only'},axios:{},'@azure/storage-blob':{BlobServiceClient:{fromConnectionString:()=>({getContainerClient:()=>({})})}},sharp(){throw Error('unexpected image');},'google-auth-library':{OAuth2Client:class{}},'../services/locationCatalog':{LocationError:class extends Error{}},'../services/emailService':Object.fromEntries(['sendVerificationEmail','sendPasswordResetEmail','sendWelcomeEmail','sendUpgradeEmail'].map(kind=>[kind,async(...args)=>{state.mail.push({kind,args});if(state.mailHook)await state.mailHook(kind,args);return{success:!state.mailFailure};}]))};
 const controller=load('controllers/auth.controller.js',modules);
 async function invoke(name,body){const res=response();await controller[name]({body},res);return res;}
 function user(overrides={}){const u={id:nextId++,email:'synthetic@example.invalid',name:'Synthetic',password:hash('original-password'),status:'active',user_type:'parent',is_verified:1,metadata:{auth_provider:'local',location:{keep:true}},...overrides};state.users.push(u);return u;}
 return{state,invoke,user,services,pool};
}

const reg={correo:'synthetic@example.invalid',usuario:'Synthetic',clave:'attacker-known-initial-password'};
const finalPassword='owner-final-password';
const verificationMail=h=>h.state.mail.filter(m=>m.kind==='sendVerificationEmail');
const proof=h=>({email:reg.correo,code:verificationMail(h).at(-1).args[1],newPassword:finalPassword});
const pending=(h,overrides={})=>h.user({status:'inactive',is_verified:0,metadata:{auth_provider:'local',registration_completed:false,location:{keep:true},private_profile:{keep:true},auth_session_version:7},...overrides});
const challenge=u=>u.metadata.auth_challenges.email_verification;
test('proof atomically replaces attacker-known signup password and issues the incremented session version without exposing user data',async()=>{
 const h=fixture();await h.invoke('registerWithVerification',reg);await h.invoke('registerWithVerification',{...reg,clave:'different-attacker-password'});
 assert.equal(h.state.users.length,1);assert.equal(h.state.tokens.size,0);assert.equal((await h.invoke('login',{email:reg.correo,password:reg.clave})).statusCode,403);
 const body=proof(h);assert.equal((await h.invoke('verifyEmail',{email:body.email,code:body.code})).statusCode,400);assert.equal(h.state.tokens.size,0);
 const res=await h.invoke('verifyEmail',body);assert.equal(res.statusCode,200);assert.equal(res.body.user,undefined);assert.equal(res.body.requiresProfile,true);
 const claims=h.state.tokens.get(res.body.token).claims;assert.equal(claims.sv,1);assert.deepEqual([...claims.roles],['parent']);assert.equal(h.state.users[0].metadata.auth_session_version,1);
 for(const password of [reg.clave,'different-attacker-password'])assert.equal((await h.invoke('login',{email:reg.correo,password})).statusCode,401);
 assert.equal((await h.invoke('login',{email:reg.correo,password:finalPassword})).statusCode,200);assert.equal(h.state.subscriptions.length,1);
});
test('parallel registration and proof create one pending account and one trial; replay denies',async()=>{
 const h=fixture();await Promise.all([h.invoke('registerWithVerification',reg),h.invoke('registerWithVerification',{...reg,correo:reg.correo.toUpperCase()})]);
 assert.equal(h.state.users.length,1);assert.equal(verificationMail(h).length,1);assert.equal(h.state.tokens.size,0);
 const body=proof(h),results=await Promise.all([h.invoke('verifyEmail',body),h.invoke('verifyEmail',body)]);assert.deepEqual(results.map(r=>r.statusCode).sort(),[200,400]);assert.equal(h.state.subscriptions.length,1);assert.equal(h.state.tokens.size,1);assert.equal((await h.invoke('verifyEmail',body)).statusCode,400);
});
test('resend issues only email proof, keeps unrelated metadata and increments the existing session version on proof',async()=>{
 const h=fixture();const u=pending(h);await h.invoke('resendVerificationCode',{email:u.email});const before=structuredClone(u.metadata);
 assert.equal(verificationMail(h).length,1);assert.equal(h.state.sql.some(x=>x.q.includes('verification_codes')),false);assert.equal(h.state.users.length,1);
 assert.equal((await h.invoke('verifyEmail',proof(h))).statusCode,200);assert.deepEqual(u.metadata.location,before.location);assert.deepEqual(u.metadata.private_profile,before.private_profile);assert.equal(u.metadata.auth_session_version,8);assert.equal(challenge(u).used,true);
});
test('unknown, active, non-parent and social accounts have generic resend responses without issuing proof',async()=>{
 const bodies=[];for(const kind of ['unknown','active','therapist','social','completed']){const h=fixture();if(kind!=='unknown')pending(h,kind==='active'?{status:'active',is_verified:1}:kind==='therapist'?{user_type:'therapist'}:kind==='social'?{metadata:{auth_provider:'google'}}:{metadata:{auth_provider:'local',registration_completed:true}});const res=await h.invoke('resendVerificationCode',{email:reg.correo});assert.equal(res.statusCode,200);bodies.push(JSON.stringify(res.body));assert.equal(verificationMail(h).length,0);assert.equal(h.state.tokens.size,0);}assert.equal(new Set(bodies).size,1);
});
test('five wrong code attempts persist, exhaust proof and block the correct code',async()=>{
 const h=fixture();const u=pending(h);await h.invoke('resendVerificationCode',{email:u.email});const body=proof(h);for(let i=1;i<=5;i++){const code=body.code==='000000'?'999999':'000000';assert.equal((await h.invoke('verifyEmail',{...body,code})).statusCode,400);assert.equal(challenge(u).attempts,i);}assert.equal((await h.invoke('verifyEmail',body)).statusCode,400);assert.equal(h.state.tokens.size,0);assert.equal(u.is_verified,0);
});
test('expired and legacy-table-only codes cannot verify; resend supplies a new usable purpose-bound proof',async()=>{
 const h=fixture();const u=pending(h);assert.equal((await h.invoke('verifyEmail',{email:u.email,code:'123456',newPassword:finalPassword})).statusCode,400);
 await h.invoke('resendVerificationCode',{email:u.email});const body=proof(h);challenge(u).expiresAt=Date.now()-1;assert.equal((await h.invoke('verifyEmail',body)).statusCode,400);challenge(u).sentAt=Date.now()-61000;
 await h.invoke('resendVerificationCode',{email:u.email});assert.equal(verificationMail(h).length,2);assert.equal((await h.invoke('verifyEmail',proof(h))).statusCode,200);assert.equal(h.state.sql.some(x=>x.q.includes('verification_codes')),false);
});
test('resend cooldown and hourly cap hold across parallel callers',async()=>{
 const h=fixture();const u=pending(h);await Promise.all(Array.from({length:8},()=>h.invoke('resendVerificationCode',{email:u.email})));assert.equal(verificationMail(h).length,1);
 for(let i=0;i<4;i++){challenge(u).sentAt=Date.now()-61000;await h.invoke('resendVerificationCode',{email:u.email});}assert.equal(verificationMail(h).length,5);challenge(u).sentAt=Date.now()-61000;await h.invoke('resendVerificationCode',{email:u.email});assert.equal(verificationMail(h).length,5);
});
test('failed delivery leaves prior proof and metadata unchanged and first signup safely pending',async()=>{
 const h=fixture();const u=pending(h);await h.invoke('resendVerificationCode',{email:u.email});challenge(u).sentAt=Date.now()-61000;const before=structuredClone(u);h.state.mailFailure=true;
 assert.equal((await h.invoke('resendVerificationCode',{email:u.email})).statusCode,503);assert.deepEqual(h.state.users[0],before);assert.equal(h.state.tokens.size,0);
 const first=fixture();first.state.mailFailure=true;assert.equal((await first.invoke('registerWithVerification',reg)).statusCode,503);assert.equal(first.state.users.length,1);assert.equal(first.state.users[0].is_verified,0);assert.equal(first.state.users[0].status,'inactive');assert.equal(first.state.users[0].metadata.auth_challenges,undefined);
});
test('trial creation failure rolls back password, status and proof consumption; retry can succeed',async()=>{
 const h=fixture();pending(h);await h.invoke('resendVerificationCode',{email:reg.correo});const body=proof(h),before=structuredClone(h.state.users[0]);h.state.failSql=q=>q.startsWith('INSERT INTO subscriptions');assert.equal((await h.invoke('verifyEmail',body)).statusCode,503);assert.deepEqual(h.state.users[0],before);assert.equal(h.state.tokens.size,0);assert.equal(h.state.subscriptions.length,0);h.state.failSql=null;assert.equal((await h.invoke('verifyEmail',body)).statusCode,200);assert.equal(h.state.subscriptions.length,1);
});
test('existing active or trial subscription is preserved rather than duplicated',async()=>{
 const h=fixture();const u=pending(h);h.state.subscriptions.push({user_id:u.id,estado:'trial',fecha_fin:new Date(Date.now()+86400000)});await h.invoke('resendVerificationCode',{email:u.email});assert.equal((await h.invoke('verifyEmail',proof(h))).statusCode,200);assert.equal(h.state.subscriptions.length,1);
});
test('public role fields cannot turn new registration or verification into privileged account',async()=>{
 const h=fixture();await h.invoke('registerWithVerification',{...reg,user_type:'admin',role:'therapist',is_verified:1,status:'active'});const u=h.state.users[0];assert.equal(u.user_type,'parent');assert.equal(u.is_verified,0);assert.equal(u.status,'inactive');assert.equal((await h.invoke('verifyEmail',{...proof(h),role:'admin'})).statusCode,200);assert.deepEqual([...([...h.state.tokens.values()][0].claims.roles)],['parent']);
});
