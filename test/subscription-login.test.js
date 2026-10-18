'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
const validity=require('../services/subscriptionValidity');
function load({instant='2026-10-21T04:59:59Z',state='trial',start='2026-10-19',end='2026-10-20',pending=false,passwordOK=true,otpOK=true,existing=true}={}){
 const user={id:1,email:'synthetic@example.invalid',name:'Synthetic',password:'hash',user_type:'parent',status:pending?'inactive':'active',is_verified:pending?0:1,metadata:'{}'};
 const calls=[],tokens=[];let commits=0,rollbacks=0,consumes=0,inserted=0,subReads=0,connectionCount=0;
 async function query(sql,args){calls.push({sql,args});if(sql.includes('FROM subscriptions')){subReads++;return existing||subReads>1?[[{id:1,estado:state,start_date:start,end_date:end,plan_name:'Synthetic plan'}]]:[[]];}if(sql.includes('FROM users'))return [[{...user}]];if(sql.includes('FROM client_profiles'))return [[]];if(sql.includes('FROM subscription_plans'))return [[{id:1}]];if(sql.includes('INSERT INTO subscriptions')){inserted++;return [{insertId:1}];}if(sql.startsWith('UPDATE users'))return [{affectedRows:1}];throw Error('Unexpected synthetic SQL '+sql);}
 const conn={query,execute:query,beginTransaction:async()=>{},commit:async()=>{commits++;},rollback:async()=>{rollbacks++;},release(){}};
 const pool={query,getConnection:async()=>{connectionCount++;return conn;}};
 const sandbox={exports:{},console:{log(){},error(){},warn(){}},process:{env:{}},Date,require:n=>{
  if(n==='../services/subscriptionValidity')return {...validity,requestDay:req=>validity.requestDay(req,new Date(instant))};
  if(n==='../utils/age')return require('../utils/age');if(n==='../utils/therapyOutcome')return require('../utils/therapyOutcome');
  if(n==='../config/db')return pool;
  if(n==='jsonwebtoken')return {sign:payload=>{tokens.push(payload);return 'synthetic-token';}};
  if(n==='bcryptjs')return {compare:async()=>passwordOK,hash:async()=> 'synthetic-hash'};
  if(n==='../services/sessionVersion')return {readLocked:async()=>1,fromMetadata:()=>0,incrementLocked:async()=>1};
  if(n==='../services/emailVerification')return {normalizeEmail:x=>typeof x==='string'?x.toLowerCase():null,validPassword:x=>x==='strong-password',metadata:u=>JSON.parse(u.metadata||'{}'),consume:async()=>{consumes++;return otpOK;},invalidate:async()=>{}};
  if(n==='../services/emailService')return {sendWelcomeEmail:async()=>{}};
  if(n==='google-auth-library')return {OAuth2Client:class{}};
  if(n==='@azure/storage-blob')return {BlobServiceClient:{fromConnectionString:()=>({getContainerClient:()=>({})})}};
  return {};
 }};
 vm.runInNewContext(fs.readFileSync(require.resolve('../controllers/auth.controller'),'utf8'),sandbox);
 const res={statusCode:200,status(s){this.statusCode=s;return this;},json(v){this.body=v;return this;}};
 return {api:sandbox.exports,res,calls,tokens,stats:()=>({commits,rollbacks,consumes,inserted,connectionCount})};
}
for(const instant of ['2026-10-21T04:59:59Z','2026-10-21T05:00:00Z'])test('login civil expiry '+instant,async()=>{
 const f=load({instant});await f.api.login({body:{email:'synthetic@example.invalid',password:'password'}},f.res);assert.equal(f.res.statusCode,200);assert.equal(f.res.body.success,true);
 const u=f.res.body.user;assert.equal(u.subscription_status,instant.includes('04:')?'trial':'none');assert.equal(u.expiresOn,'2026-10-20');assert.equal(u.expiresAt,'2026-10-21T00:00:00-05:00');assert.equal(u.validityContractVersion,2);assert.equal(f.tokens[0].expiresOn,u.expiresOn);
 const q=f.calls.find(c=>c.sql.includes('FROM subscriptions'));assert.match(q.sql,/DATE_FORMAT/);assert.equal(q.args[1],q.args[2]);
});
test('login invalid password fails before subscription or session creation',async()=>{const f=load({passwordOK:false});await f.api.login({body:{email:'synthetic@example.invalid',password:'wrong'}},f.res);assert.equal(f.res.statusCode,401);assert.equal(f.stats().connectionCount,0);assert.equal(f.tokens.length,0);assert.ok(!f.calls.some(c=>c.sql.includes('subscriptions')));});
test('null end and future start never grant active login subscription',async()=>{for(const cfg of [{end:null},{start:'2026-10-21'}]){const f=load(cfg);await f.api.login({body:{email:'synthetic@example.invalid',password:'password'}},f.res);assert.equal(f.res.body.user.subscription_status,'none');assert.equal(f.res.body.user.trial_end_date,null);}});
test('OTP invalid attempts still commit without activation/token/subscription',async()=>{const f=load({pending:true,otpOK:false});await f.api.verifyEmail({body:{email:'synthetic@example.invalid',code:'123456',newPassword:'strong-password'}},f.res);assert.equal(f.res.statusCode,400);assert.equal(f.stats().consumes,1);assert.equal(f.stats().commits,1);assert.equal(f.tokens.length,0);assert.ok(!f.calls.some(c=>c.sql.includes('UPDATE users')||c.sql.includes('subscriptions')));});
test('OTP success reads persisted civil trial dates without changing trial period writer',async()=>{const f=load({pending:true,existing:false});await f.api.verifyEmail({body:{email:'synthetic@example.invalid',code:'123456',newPassword:'strong-password'}},f.res);assert.equal(f.res.statusCode,200);assert.equal(f.res.body.subscription_status,'trial');assert.equal(f.res.body.expiresOn,'2026-10-20');assert.equal(f.res.body.trial_end_date,'2026-10-21T00:00:00-05:00');assert.equal(f.stats().inserted,1);assert.equal(f.stats().commits,1);assert.equal(f.stats().consumes,1);assert.equal(f.tokens.length,1);});
