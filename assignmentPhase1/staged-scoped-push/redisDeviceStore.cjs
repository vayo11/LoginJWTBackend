'use strict';
// New namespace only. Redis connection is injected; no credentials, socket or network is created.
const {createHash}=require('node:crypto');
const hash=x=>createHash('sha256').update(x).digest('hex');
const PREFIX='autismo:push:scoped:v1:{registry}:';
const registerScript=`
local p=ARGV[1];local d=cjson.decode(ARGV[2]);local now=tonumber(ARGV[3]);local ttl=math.min(7776000,math.ceil((d.expiresAt-now)/1000))
if ttl<1 then return redis.error_reply('expired-device') end
local function remove(k)
 local raw=redis.call('GET',k);if not raw then return end;local old=cjson.decode(raw)
 redis.call('SREM',p..'user:'..old.userId,k)
 if redis.call('GET',old.installationKey)==k then redis.call('DEL',old.installationKey) end
 redis.call('DEL',k)
end
for _,k in ipairs(redis.call('SMEMBERS',KEYS[2])) do if redis.call('EXISTS',k)==0 then redis.call('SREM',KEYS[2],k) end end
local prior=redis.call('GET',KEYS[3]);local existing=redis.call('GET',KEYS[1]);local count=redis.call('SCARD',KEYS[2])
local ownExisting=existing and cjson.decode(existing).userId==d.userId;local priorRaw=prior and redis.call('GET',prior);local ownPrior=priorRaw and cjson.decode(priorRaw).userId==d.userId
if count>=8 and not ownExisting and not ownPrior then return redis.error_reply('device-limit') end
if prior and prior~=KEYS[1] then remove(prior) end
remove(KEYS[1]);redis.call('SET',KEYS[1],ARGV[2],'EX',ttl);redis.call('SET',KEYS[3],KEYS[1],'EX',ttl)
redis.call('SADD',KEYS[2],KEYS[1]);redis.call('EXPIRE',KEYS[2],7776001);return 1`;
const removeScript=`local raw=redis.call('GET',KEYS[1]);if not raw then return 0 end;local d=cjson.decode(raw)
if d.userId~=ARGV[1] or tostring(d.sessionVersion)~=ARGV[2] or (ARGV[3]~='' and d.revision~=ARGV[3]) then return 0 end
redis.call('DEL',KEYS[1]);redis.call('SREM',KEYS[2],KEYS[1]);if redis.call('GET',d.installationKey)==KEYS[1] then redis.call('DEL',d.installationKey) end;return 1`;
const claimScript=`local raw=redis.call('GET',KEYS[1]);if raw~=ARGV[1] then return 'changed' end
local d=cjson.decode(raw);if d.expiresAt<=tonumber(ARGV[2]) or tonumber(ARGV[3])<=tonumber(ARGV[2]) then return 'expired' end
local existing=redis.call('GET',KEYS[2]);if existing then return cjson.decode(existing).state end
redis.call('SET',KEYS[2],cjson.encode({state='pending',revision=d.revision}),'EX',86400);return 'claimed'`;
const finishScript=`local raw=redis.call('GET',KEYS[1]);if not raw then return redis.error_reply('claim-missing') end
local d=cjson.decode(raw);if d.revision~=ARGV[1] then return redis.error_reply('claim-owner') end
if d.state~='pending' then return d.state end;d.state=ARGV[2];redis.call('SET',KEYS[1],cjson.encode(d),'KEEPTTL');return d.state`;
function createRedisDeviceStore({redis,now=Date.now}={}){
 for(const f of ['get','sMembers','eval'])if(typeof redis?.[f]!=='function')throw Error('SCOPED_PUSH_REDIS_REQUIRED');
 const rk=t=>PREFIX+'token:'+hash(t),uk=u=>PREFIX+'user:'+u,ik=d=>PREFIX+'installation:'+hash(d.appKey+':'+d.installationId);
 const ck=(d,c)=>PREFIX+'delivery:'+c+':'+d.userId+':'+d.sessionVersion+':'+hash(d.token);
 const raw=d=>JSON.stringify(d);
 async function register(d){const record={...d,installationKey:ik(d)};await redis.eval(registerScript,{keys:[rk(d.token),uk(d.userId),record.installationKey],arguments:[PREFIX,raw(record),String(now())]});}
 async function unregister(d){return redis.eval(removeScript,{keys:[rk(d.token),uk(d.userId)],arguments:[d.userId,String(d.sessionVersion),'']});}
 async function remove(d){return redis.eval(removeScript,{keys:[rk(d.token),uk(d.userId)],arguments:[d.userId,String(d.sessionVersion),d.revision]});}
 async function list(userId){const keys=await redis.sMembers(uk(userId));if(keys.length>8)throw Error('SCOPED_PUSH_REGISTRY_LIMIT');const result=[];for(const k of keys){if(!k.startsWith(PREFIX+'token:'))throw Error('SCOPED_PUSH_REGISTRY_INVALID');const value=await redis.get(k);if(!value)continue;const d=JSON.parse(value);if(!d||d.userId!==userId||typeof d.token!=='string'||rk(d.token)!==k||d.installationKey!==ik(d))throw Error('SCOPED_PUSH_REGISTRY_INVALID');result.push(d);}return result;}
 async function claim({record,callId,expiresAt}){return redis.eval(claimScript,{keys:[rk(record.token),ck(record,callId)],arguments:[raw(record),String(now()),String(expiresAt)]});}
 async function finish({record,callId,state}){if(!['delivered','unknown','rejected'].includes(state))throw Error('SCOPED_PUSH_STATE_INVALID');return redis.eval(finishScript,{keys:[ck(record,callId)],arguments:[record.revision,state]});}
 async function isCurrent(d){return await redis.get(rk(d.token))===raw(d);}
 return {register,unregister,remove,list,claim,finish,isCurrent};
}
module.exports={createRedisDeviceStore,registerScript,removeScript,claimScript,finishScript};
