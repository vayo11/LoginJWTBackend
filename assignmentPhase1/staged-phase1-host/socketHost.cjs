'use strict';
const {createRemoteScopedCallService}=require('../staged-scoped-calls/scopedCallHttpBridge.cjs');
const {createSocketBearerRegistry,mountScopedCallNamespace}=require('../staged-scoped-calls/scopedNamespace.cjs');
const {createScopedSocketCoordinator}=require('../staged-scoped-calls/scopedSocketCoordinator.cjs');
const {mountLegacySocketRetirement}=require('../staged-scoped-calls/legacySocketRetirement.cjs');
const {createExistingTurnIceProvider}=require('../staged-scoped-calls/existingTurnIceProvider.cjs');
const {createRedisDeviceStore}=require('../staged-scoped-push/redisDeviceStore.cjs');
const {createSocketChatDelivery}=require('../staged-scoped-chat-notifications/socketDelivery.cjs');
const {createRemoteDeviceAuthorizer:createChatDeviceAuthorizer}=require('../staged-scoped-chat-notifications/httpBridge.cjs');
const {createSocketMeetingDelivery}=require('../staged-scoped-meeting-notifications/socketDelivery.cjs');
const {createRemoteDeviceAuthorizer}=require('../staged-scoped-meeting-notifications/httpBridge.cjs');
const {createScopedPush}=require('../staged-scoped-push/scopedPush.cjs');
function safeBase(value){const u=new URL(value);if(u.protocol!=='https:'||u.username||u.password||u.search||u.hash)throw Error('SCOPED_HTTPS_API_REQUIRED');return u.href.replace(/\/$/,'');}
function createSocketHost({auth,push,apiAuthBaseUrl,fetchImpl,turnUrls,turnSharedSecret,setIntervalFn,clearIntervalFn,webhookSecret}={}){
 if(typeof auth?.fromRequest!=='function'||typeof push?.phase1?.sender?.send!=='function'||!push.phase1.redis||typeof fetchImpl!=='function')throw Error('SCOPED_SOCKET_SOURCE_DEPENDENCIES_REQUIRED');
 const base=safeBase(apiAuthBaseUrl),registry=createSocketBearerRegistry();
 async function readMode({claims,identity}){const bearer=identity?'Bearer '+identity.token:registry.getBearer({claims});const response=await fetchImpl(base+'/child-chat/mode',{headers:{authorization:bearer},signal:AbortSignal.timeout(5000),cache:'no-store',redirect:'error'});const r=await response.json();if(!response.ok||r.success!==true||String(r.actorId)!==String(claims.id)||!['legacy','child-epoch-v1'].includes(r.mode))throw Error('SCOPED_MODE_UNAVAILABLE');return r;}
 const service=createRemoteScopedCallService({apiBridgeBaseUrl:base+'/scoped-call-bridge',fetchImpl,getBearer:input=>registry.getBearer(input)});
 const noticeDelivery=createSocketMeetingDelivery({store:createRedisDeviceStore({redis:push.phase1.redis}),redis:push.phase1.redis,sender:push.phase1.sender,authorizeDevice:createRemoteDeviceAuthorizer({apiAuthBaseUrl:base,webhookSecret,fetchImpl})});
 const chatNoticeDelivery=createSocketChatDelivery({store:createRedisDeviceStore({redis:push.phase1.redis}),redis:push.phase1.redis,sender:push.phase1.sender,authorizeDevice:createChatDeviceAuthorizer({apiAuthBaseUrl:base,webhookSecret,fetchImpl})});
 const scopedPush=createScopedPush({store:createRedisDeviceStore({redis:push.phase1.redis}),authorizeRegistration:service.deviceIdentity,authorizePush:service.authorizePush,sender:push.phase1.sender});
 const coordinator=createScopedSocketCoordinator({service,readMode,readIceServers:createExistingTurnIceProvider({turnUrls,turnSharedSecret}),push:scopedPush,coordinatedReady:true,coordinatedPushReady:true,...(setIntervalFn?{setIntervalFn}:{}),...(clearIntervalFn?{clearIntervalFn}:{})});
 function mount(io){mountLegacySocketRetirement({io,auth,readMode,coordinatedReady:true,...(setIntervalFn?{setIntervalFn}:{}),...(clearIntervalFn?{clearIntervalFn}:{})});return mountScopedCallNamespace({io,auth,coordinator,registry});}
 async function handleBinding(req,res,url){if(!url.pathname.startsWith('/scoped-socket-binding/'))return false;res.setHeader('Cache-Control','private, no-store');res.setHeader('Content-Type','application/json');try{if(req.method!=='GET')throw Error();const identity=auth.fromRequest(req),socketId=decodeURIComponent(url.pathname.slice('/scoped-socket-binding/'.length));if(!/^[A-Za-z0-9_:.-]{1,128}$/.test(socketId))throw Error();const binding=coordinator.resolveSocketBinding({claims:identity.claims,socketId});await readMode({claims:identity.claims,identity});res.writeHead(200);res.end(JSON.stringify({success:true,...binding}));}catch{res.writeHead(403);res.end(JSON.stringify({success:false,error:'CALL_SOCKET_BINDING_INVALID'}));}return true;}
 return {mount,handleBinding,handleNotice:async data=>{const result=await noticeDelivery.handleNotice(data);return result.handled?result:chatNoticeDelivery.handleNotice(data);},coordinator,registry,readMode,stop:()=>coordinator.shutdown()};
}
module.exports={createSocketHost};
