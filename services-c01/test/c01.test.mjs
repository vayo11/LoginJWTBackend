import { before,after,test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPair, SignJWT } from 'jose';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAuthenticator, validateMetadata } from '../src/entra.mjs';
import { buildIdentity,buildAccess,identityClient } from '../src/http.mjs';
import { readIdentityLinks,readAccessGrants } from '../src/store.mjs';

const tenantId='00000000-0000-0000-0000-000000000001';
const audience='00000000-0000-0000-0000-000000000002';
const client='00000000-0000-0000-0000-000000000003';
const therapistOid='00000000-0000-0000-0000-000000000004';
const parentOid='00000000-0000-0000-0000-000000000005';
const unknownOid='00000000-0000-0000-0000-000000000006';
const issuer='https://example.ciamlogin.com/'+tenantId+'/v2.0';
let dir,keys,other,identity,access,idOrigin,accessOrigin;
const stop=server=>server?.listening ? new Promise((r,j)=>server.close(e=>e?j(e):r())) : undefined;
const listen=server=>new Promise((r,j)=>{
  server.once('error',j);server.listen(0,'127.0.0.1',()=>r('http://127.0.0.1:'+server.address().port));
});

before(async()=>{
  dir=await mkdtemp(join(tmpdir(),'c01-tests-'));
  const links=join(dir,'links.json'),grants=join(dir,'grants.json');
  await writeFile(links,JSON.stringify([{tenantId,objectId:therapistOid,userId:'therapist-test'},
    {tenantId,objectId:parentOid,userId:'parent-test'}]));
  await writeFile(grants,JSON.stringify([
    {userId:'therapist-test',childId:'child-a',role:'therapist',active:true},
    {userId:'therapist-test',childId:'child-b',role:'therapist',active:false},
    {userId:'parent-test',childId:'child-a',role:'parent',active:true}]));
  keys=await generateKeyPair('RS256');
  other=await generateKeyPair('RS256');
  const authenticator=()=>createAuthenticator({issuer,tenantId,audience,clients:[client],scope:'access_as_user',key:keys.publicKey});
  identity=buildIdentity({authenticate:authenticator(),resolveIdentity:await readIdentityLinks(links)});
  idOrigin=await listen(identity);
  access=buildAccess({authenticate:authenticator(),resolveUserId:identityClient(idOrigin),
    allowed:await readAccessGrants(grants)});
  accessOrigin=await listen(access);
});
after(async()=>{await Promise.all([stop(identity),stop(access)]);if(dir) await rm(dir,{recursive:true,force:true});});

async function token(overrides={},signer=keys.privateKey) {
  const now=Math.floor(Date.now()/1000);
  return new SignJWT({oid:therapistOid,tid:tenantId,azp:client,ver:'2.0',scp:'access_as_user',
    iss:issuer,aud:audience,sub:'synthetic-subject',iat:now,nbf:now,exp:now+120,...overrides})
    .setProtectedHeader({alg:'RS256'}).sign(signer);
}
function me(t) { return fetch(idOrigin+'/v1/identity/me',{headers:t?{authorization:'Bearer '+t}:{}}); }
function check(t, payload={childId:'child-a',action:'record.read'}) {
  return fetch(accessOrigin+'/v1/access/check',{method:'POST',
    headers:{authorization:'Bearer '+t,'content-type':'application/json'},body:JSON.stringify(payload)});
}

test('two distinct HTTP processes expose liveness',async()=>{
  assert.notEqual(accessOrigin,idOrigin);
  const ids=await Promise.all([idOrigin,accessOrigin].map(async u=>(await fetch(u+'/healthz')).json()));
  assert.deepEqual(ids.map(x=>x.service),['identity','access']);
});
test('verified token finds only a prelinked account',async()=>{
  const res=await me(await token());
  assert.equal(res.status,200);assert.deepEqual(await res.json(),{userId:'therapist-test'});
});
test('matching email is not enough to link an account',async()=>{
  const res=await me(await token({oid:unknownOid,email:'therapist@example.invalid'}));
  assert.equal(res.status,403);
});
test('missing authorization is rejected',async()=>assert.equal((await me()).status,401));
for (const [name,claims] of Object.entries({
  'other tenant':{tid:'00000000-0000-0000-0000-000000000099'},
  'other audience':{aud:'00000000-0000-0000-0000-000000000099'},
  'other issuer':{iss:'https://elsewhere.example.invalid'},
  'unregistered frontend':{azp:'00000000-0000-0000-0000-000000000099'},
  'ID token with no delegated scope':{scp:undefined},
  'application token':{idtyp:'app'},
  'expired token':{exp:1},
  'missing expiration':{exp:undefined}
})) test(name+' is rejected',async()=>assert.equal((await me(await token(claims))).status,401));
test('token signature from an unrelated key is rejected',async()=>assert.equal((await me(await token({},other.privateKey))).status,401));
test('a different delegated scope is denied',async()=>assert.equal((await me(await token({scp:'elsewhere'}))).status,403));
test('assigned therapist may read the selected child record',async()=>{
  const r=await check(await token());assert.equal(r.status,200);assert.deepEqual(await r.json(),{allowed:true});
});
test('inactive assignment and other child are denied',async()=>{
  const t=await token();
  for (const childId of ['child-b','child-c']) assert.equal((await check(t,{childId,action:'record.read'})).status,403);
});
test('parent may see progress, not professional record',async()=>{
  const t=await token({oid:parentOid});
  assert.equal((await check(t)).status,403);
  assert.equal((await check(t,{childId:'child-a',action:'progress.read'})).status,200);
});
test('request body cannot choose another actor',async()=>{
  const r=await check(await token({oid:parentOid}),{childId:'child-a',action:'record.read',userId:'therapist-test'});
  assert.equal(r.status,400);
});
test('unknown identity is denied by access',async()=>assert.equal((await check(await token({oid:unknownOid}))).status,403));
test('unavailable identity dependency never grants access',async()=>{
  const portProbe=createPortProbe();
  const origin=await listen(portProbe);
  await stop(portProbe);
  const server=buildAccess({authenticate:createAuthenticator({issuer,tenantId,audience,clients:[client],scope:'access_as_user',key:keys.publicKey}),
    resolveUserId:identityClient(origin),allowed:()=>{throw Error('must not check');}});
  try {
    const u=await listen(server);
    const r=await fetch(u+'/v1/access/check',{method:'POST',headers:{authorization:'Bearer '+await token(),'content-type':'application/json'},
      body:JSON.stringify({childId:'child-a',action:'record.read'})});
    assert.equal(r.status,503);
  } finally { await stop(server); }
});
function createPortProbe() { return buildIdentity({authenticate:()=>{throw Error('unused');},resolveIdentity:()=>{}}); }

test('tenant-name discovery accepts the documented tenant-GUID issuer unchanged',()=>{
  const base='https://'+tenantId+'.ciamlogin.com/'+tenantId;
  const official={issuer:base+'/v2.0',jwks_uri:base+'/discovery/v2.0/keys'};
  assert.equal(validateMetadata(official,'example.ciamlogin.com',tenantId).issuer,official.issuer);
  assert.throws(()=>validateMetadata({...official,jwks_uri:'https://example.invalid/keys'},'example.ciamlogin.com',tenantId));
});
