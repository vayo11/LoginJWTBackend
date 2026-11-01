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
  if(q.startsWith('SELECT id, email, name, password') && q.endsWith('WHERE email = ?'))return[state.users.filter(u=>u.email.toLowerCase()===String(p[0]).toLowerCase()).map(clone)];
  if(q.startsWith('SELECT * FROM verification_codes'))return[[]];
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
  if(q.includes("?, JSON_EXTRACT(?, '$')")){assert.match(p[0],/^\$\.auth_challenges\.(email_verification|pending_password_reset|password_reset|social_link)$/);u.metadata.auth_challenges[p[0].split('.').at(-1)]=JSON.parse(p[1]);return[{affectedRows:1}];}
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

const email='synthetic@example.invalid';
const oldPassword='original-password';
const recoveredPassword='owner-recovered-password';
const finalPassword='owner-final-password';
const pending=h=>h.user({status:'inactive',is_verified:0,metadata:{auth_provider:'local',registration_completed:false,location:{keep:true}}});
const lastCode=(h,kind)=>h.state.mail.filter(m=>m.kind===kind).at(-1).args[1];
const resetBody=h=>({email,code:lastCode(h,'sendPasswordResetEmail'),newPassword:recoveredPassword});
const verificationBody=h=>({email,code:lastCode(h,'sendVerificationEmail'),newPassword:finalPassword});
const challenge=(u,purpose)=>u.metadata.auth_challenges[purpose];
test('pending login authenticates, sends once, then reuses proof without a JWT or protected data',async()=>{
 const h=fixture(),u=pending(h);
 const denied=await h.invoke('login',{email,password:'wrong'});assert.equal(denied.statusCode,401);assert.equal(h.state.mail.length,0);assert.equal(denied.body.requiresVerification,undefined);
 const response=await h.invoke('login',{email:'  SYNTHETIC@example.invalid ',password:oldPassword});assert.equal(response.statusCode,403);assert.equal(response.body.code,'EMAIL_VERIFICATION_REQUIRED');assert.equal(response.body.verificationDelivery,'sent');assert.equal(response.body.token,undefined);assert.equal(response.body.user,undefined);assert.ok(response.body.retryAfterSeconds>0);
 challenge(u,'email_verification').sentAt=Date.now()-61000;
 const repeat=await h.invoke('login',{email,password:oldPassword});assert.equal(repeat.body.verificationDelivery,'existing');assert.equal(h.state.mail.length,1);assert.equal(h.state.tokens.size,0);assert.equal(u.is_verified,0);
});
test('password recovery stays pending, invalidates old email proof, then new login and separate proof activate exactly once',async()=>{
 const h=fixture(),u=pending(h);await h.invoke('login',{email,password:oldPassword});const oldProof=verificationBody(h);
 assert.equal((await h.invoke('requestPasswordReset',{email})).statusCode,200);const reset=resetBody(h);
 assert.notEqual(challenge(u,'pending_password_reset').binding,u.password);assert.equal(JSON.stringify(u.metadata).includes(u.password),false);
 assert.equal((await h.invoke('verifyEmail',{...oldProof,code:reset.code})).statusCode,400);
 assert.equal((await h.invoke('resetPasswordWithOTP',reset)).statusCode,200);assert.equal(u.status,'inactive');assert.equal(u.is_verified,0);assert.equal(h.state.tokens.size,0);assert.equal(h.state.subscriptions.length,0);
 assert.equal(challenge(u,'email_verification').used,true);assert.equal(challenge(u,'pending_password_reset').used,true);
 assert.equal((await h.invoke('verifyEmail',oldProof)).statusCode,400);assert.equal((await h.invoke('resetPasswordWithOTP',reset)).statusCode,400);assert.equal((await h.invoke('login',{email,password:oldPassword})).statusCode,401);
 challenge(u,'email_verification').sentAt=Date.now()-61000;
 const login=await h.invoke('login',{email,password:recoveredPassword});assert.equal(login.statusCode,403);assert.equal(login.body.verificationDelivery,'sent');assert.equal(h.state.tokens.size,0);
 assert.equal((await h.invoke('verifyEmail',verificationBody(h))).statusCode,200);assert.equal(h.state.tokens.size,1);assert.equal(h.state.subscriptions.length,1);assert.equal((await h.invoke('login',{email,password:recoveredPassword})).statusCode,401);assert.equal((await h.invoke('login',{email,password:finalPassword})).statusCode,200);
});
test('pending reset exhaustion and expiry persist without legacy fallback',async()=>{
 const h=fixture(),u=pending(h);await h.invoke('requestPasswordReset',{email});const body=resetBody(h);
 for(let i=0;i<5;i++)assert.equal((await h.invoke('resetPasswordWithOTP',{...body,code:'000000'})).statusCode,400);
 assert.equal(challenge(u,'pending_password_reset').attempts,5);assert.equal((await h.invoke('resetPasswordWithOTP',body)).statusCode,400);assert.equal(h.state.sql.some(x=>x.q.includes('verification_codes')),false);
 challenge(u,'pending_password_reset').sentAt=Date.now()-61000;await h.invoke('requestPasswordReset',{email});challenge(u,'pending_password_reset').expiresAt=Date.now()-1;assert.equal((await h.invoke('resetPasswordWithOTP',resetBody(h))).statusCode,400);assert.equal(u.password,'synthetic-hash:'+oldPassword);
});
test('parallel pending reset consumes once and activation race accepts only one old proof',async()=>{
 const h=fixture(),u=pending(h);await h.invoke('requestPasswordReset',{email});const body=resetBody(h);
 const resets=await Promise.all([h.invoke('resetPasswordWithOTP',body),h.invoke('resetPasswordWithOTP',body)]);assert.deepEqual(resets.map(r=>r.statusCode).sort(),[200,400]);assert.equal(h.state.tokens.size,0);
 challenge(u,'pending_password_reset').sentAt=Date.now()-61000;await h.invoke('requestPasswordReset',{email});await h.invoke('login',{email,password:recoveredPassword});
 const race=await Promise.all([h.invoke('verifyEmail',verificationBody(h)),h.invoke('resetPasswordWithOTP',resetBody(h))]);assert.deepEqual(race.map(r=>r.statusCode).sort(),[200,400]);assert.equal(h.state.tokens.size,1);assert.equal(u.status,'active');assert.equal(u.password,'synthetic-hash:'+finalPassword);assert.equal(challenge(u,'pending_password_reset').used,true);
});
test('reset database failure rolls password and both proofs back together',async()=>{
 const h=fixture(),u=pending(h);await h.invoke('login',{email,password:oldPassword});await h.invoke('requestPasswordReset',{email});const body=resetBody(h),before=structuredClone(u);
 h.state.failSql=(q,p)=>q.includes("?, JSON_EXTRACT(?, '$')")&&p[0]==='$.auth_challenges.email_verification';
 assert.equal((await h.invoke('resetPasswordWithOTP',body)).statusCode,500);assert.deepEqual(h.state.users[0],before);h.state.failSql=null;assert.equal((await h.invoke('resetPasswordWithOTP',body)).statusCode,200);
});
test('repeat signup identifies existing account only after matching password and never replaces credentials',async()=>{
 const h=fixture(),u=pending(h);const original=structuredClone(u);
 const known=await h.invoke('registerWithVerification',{correo:email,usuario:'Other name',clave:oldPassword});assert.equal(known.body.requiresLogin,true);assert.equal(h.state.mail.length,0);assert.deepEqual(u,original);
 const wrong=await h.invoke('registerWithVerification',{correo:email,usuario:'Other name',clave:'unrelated-password'});assert.equal(wrong.body.requiresVerification,true);assert.equal(wrong.body.requiresLogin,undefined);assert.equal(h.state.users.length,1);assert.equal(u.password,original.password);assert.equal(u.name,original.name);assert.equal(u.is_verified,0);assert.equal(h.state.tokens.size,0);
});
