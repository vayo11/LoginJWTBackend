'use strict';
// Real service source in a strict VM: only explicitly supplied synthetic I/O.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
function load(file, dependencies, extra = {}) {
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), {
    module, exports: module.exports, Buffer, Date, setTimeout, clearTimeout, process: { env: {} },
    require(id) { assert.ok(Object.hasOwn(dependencies,id), `Unmodeled dependency ${id}`); return dependencies[id]; },
    ...extra,
  }, { filename: file });
  return module.exports;
}
function challengeFixture() {
  let serial = 123450;
  const service = load('services/emailVerification.js', {
    'node:crypto': {...crypto,randomInt:()=>++serial}, '../config/jwt': { jwtSecret: 'synthetic-only-hmac-key' },
  });
  const writes = [], mail = [];
  const conn = { async execute(sql, params) { writes.push({ sql, params }); return [{ affectedRows: 1 }]; } };
  const user = { id: 1, email: 'synthetic@example.invalid', metadata: { location: { keep: true }, auth_session_version: 4 } };
  const send = async code => { mail.push(code); return { success: true }; };
  return { service, conn, user, writes, mail, send };
}
test('narrow challenge generator uses crypto.randomInt with uniform six-digit bounds', async () => {
 const calls=[];const service=load('services/emailVerification.js',{'node:crypto':{...crypto,randomInt(...args){calls.push(args);return 654321;}},'../config/jwt':{jwtSecret:'synthetic-only'}});
 let sent;await service.issue({execute:async()=>[{affectedRows:1}]},{id:1,email:'synthetic@example.invalid',metadata:{}},'email_verification',async code=>{sent=code;return {success:true};});
 assert.equal(sent,'654321');assert.deepEqual(calls,[[100000,1000000]]);
});
test('challenge stores HMAC and random salt, never plaintext OTP; preserves unrelated metadata', async () => {
  const h = challengeFixture(); await h.service.issue(h.conn,h.user,'email_verification',h.send,100000);
  const c = h.user.metadata.auth_challenges.email_verification;
  assert.match(c.hash,/^[a-f0-9]{64}$/); assert.match(c.salt,/^[a-f0-9]{32}$/);
  assert.ok(!JSON.stringify(h.writes).includes(h.mail[0]));
  assert.deepEqual(h.user.metadata.location,{keep:true}); assert.equal(h.user.metadata.auth_session_version,4);
});
test('challenge is single use and cannot cross purpose, email, or account ID', async () => {
  const h = challengeFixture(); await h.service.issue(h.conn,h.user,'email_verification',h.send,100000);
  const original = structuredClone(h.user);
  for (const changed of [{id:2},{email:'other@example.invalid'}]) {
    const wrong = {...structuredClone(original),...changed};
    assert.equal(await h.service.consume(h.conn,wrong,'email_verification',h.mail[0],100001),false);
  }
  assert.equal(await h.service.consume(h.conn,h.user,'password_reset',h.mail[0],100001),false);
  assert.equal(await h.service.consume(h.conn,h.user,'email_verification',h.mail[0],100001),true);
  assert.equal(await h.service.consume(h.conn,h.user,'email_verification',h.mail[0],100002),false);
});
test('challenge expires at exact boundary and five wrong guesses permanently exhaust it', async () => {
  const h = challengeFixture(); await h.service.issue(h.conn,h.user,'email_verification',h.send,100000);
  const saved = structuredClone(h.user);
  assert.equal(await h.service.consume(h.conn,h.user,'email_verification',h.mail[0],100000+900000),false);
  h.user.metadata = saved.metadata;
  for(let i=0;i<5;i++) assert.equal(await h.service.consume(h.conn,h.user,'email_verification','000000',100001),false);
  assert.equal(h.user.metadata.auth_challenges.email_verification.attempts,5);
  assert.equal(await h.service.consume(h.conn,h.user,'email_verification',h.mail[0],100002),false);
});
test('resend cooldown and hourly ceiling preserve prior challenge; successful resend invalidates old code', async () => {
  const h = challengeFixture(); await h.service.issue(h.conn,h.user,'email_verification',h.send,100000);
  assert.equal((await h.service.issue(h.conn,h.user,'email_verification',h.send,159999)).throttled,true);
  assert.equal(h.mail.length,1);
  await h.service.issue(h.conn,h.user,'email_verification',h.send,160000);
  assert.equal(await h.service.consume(h.conn,h.user,'email_verification',h.mail[0],160001),false);
  for(let i=2;i<5;i++) await h.service.issue(h.conn,h.user,'email_verification',h.send,100000+i*60000);
  assert.equal((await h.service.issue(h.conn,h.user,'email_verification',h.send,400000)).throttled,true);
  assert.equal(h.mail.length,5);
});
for(const failure of ['returned','thrown']) test(`failed ${failure} email send leaves previous challenge usable`, async () => {
  const h = challengeFixture(); await h.service.issue(h.conn,h.user,'email_verification',h.send,100000);
  const before = JSON.stringify(h.user.metadata); const count = h.writes.length;
  await assert.rejects(h.service.issue(h.conn,h.user,'email_verification',async()=>{if(failure==='thrown')throw Error('private token');return {success:false};},160000),{code:'DELIVERY_UNAVAILABLE'});
  assert.equal(JSON.stringify(h.user.metadata),before); assert.equal(h.writes.length,count);
  assert.equal(await h.service.consume(h.conn,h.user,'email_verification',h.mail[0],160001),true);
});
test('password boundary uses UTF-8 bcrypt bytes and rejects embedded null', () => {
  const {service:s}=challengeFixture();
  assert.equal(s.validPassword('a'.repeat(72)),true);assert.equal(s.validPassword('a'.repeat(73)),false);
  assert.equal(s.validPassword('é'.repeat(36)),true);assert.equal(s.validPassword('é'.repeat(37)),false);
  assert.equal(s.validPassword('valid\0password'),false); assert.equal(s.validPassword('short'),false);
});

test('narrow helper refuses password reset and social purpose issuance',async()=>{
 const h=challengeFixture();for(const purpose of ['password_reset','social_link'])await assert.rejects(h.service.issue(h.conn,h.user,purpose,h.send,100000));assert.equal(h.mail.length,0);assert.equal(h.writes.length,0);
});
test('email transport timeout sanitizes failure without replacing old proof',async()=>{
 let callback;const service=load('services/emailVerification.js',{'node:crypto':crypto,'../config/jwt':{jwtSecret:'synthetic-only'}},{setTimeout(fn){callback=fn;return 1;},clearTimeout(){}});
 const user={id:1,email:'synthetic@example.invalid',metadata:{keep:true}},writes=[];const promise=service.issue({execute:async(...args)=>writes.push(args)},user,'email_verification',()=>new Promise(()=>{}),100000);await Promise.resolve();callback();await assert.rejects(promise,{code:'DELIVERY_UNAVAILABLE'});assert.equal(writes.length,0);assert.deepEqual(user.metadata,{keep:true});
});
