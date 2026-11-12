'use strict';
const {createGuardedLegacyOutbox}=require('./guardedLegacyOutbox.cjs');
const installations=new WeakMap();
// Startup composition only, never HTTP/body configuration. No timers or network on import.
function installLegacyOutboxHost(db,{assertReady,assertLegacyRetirementReady,fetchImpl=globalThis.fetch}={}){
 if(!db||typeof assertReady!=='function'||typeof fetchImpl!=='function')throw Error('LEGACY_OUTBOX_COMPOSITION_REQUIRED');
 if(installations.has(db))throw Error('LEGACY_OUTBOX_ALREADY_INSTALLED');
 installations.set(db,{assertReady,assertLegacyRetirementReady,fetchImpl});
}
async function assertNotificationHostReady(db,{retireLegacy=false}={}){
 const installed=installations.get(db);if(!installed)throw Error('LEGACY_OUTBOX_COMPOSITION_REQUIRED');
 await installed.assertReady();
 if(retireLegacy){if(typeof installed.assertLegacyRetirementReady!=='function')throw Error('LEGACY_RETIREMENT_COVERAGE_REQUIRED');await installed.assertLegacyRetirementReady();}
}
function startChatOutbox(db,env=process.env){
 const installed=installations.get(db);if(!installed)throw Error('LEGACY_OUTBOX_COMPOSITION_REQUIRED');
 const url=env.CHAT_SOCKET_BACKEND_URL?.replace(/\/$/,'');
 if(!url?.startsWith('https://')||!env.CHAT_WEBHOOK_SECRET)throw Error('notification-webhook-not-configured');
 const worker=createGuardedLegacyOutbox({db,ready:true,dispatch:async event=>{
  await installed.assertReady();
  const response=await installed.fetchImpl(url+'/internal/message-notification',{
   method:'POST',headers:{'Content-Type':'application/json','X-Chat-Webhook-Secret':env.CHAT_WEBHOOK_SECRET},
   body:JSON.stringify(event),signal:AbortSignal.timeout(10000)});
  if(!response.ok)throw Error('LEGACY_NOTIFICATION_OUTCOME_UNCERTAIN');
 }});
 let stopped=false;
 const tick=async()=>{if(stopped)return;try{await installed.assertReady();await worker.tick();}catch{/* no payload, token or secret logging; durable queue remains */}};
 const timer=setInterval(tick,2000);timer.unref();void tick();
 return ()=>{stopped=true;clearInterval(timer);};
}
module.exports={installLegacyOutboxHost,startChatOutbox,assertNotificationHostReady};
