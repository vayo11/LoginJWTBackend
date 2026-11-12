'use strict';
// Explicit process-local preload. Nothing defaults to ready or reads credentials.
// The approved release preloader must configure this before server.js is loaded.
const {installWriterHost,composeApiHost}=require('./host.cjs');
let options,apiHost,sourceSession,reaper;
function configure(value){if(options)throw Error('PHASE1_HOST_ALREADY_CONFIGURED');if(typeof value?.readiness!=='function')throw Error('PHASE1_HOST_CONFIGURATION_REQUIRED');options=Object.freeze({...value});}
function required(){if(!options)throw Error('PHASE1_HOST_NOT_CONFIGURED');return options;}
function installWriters(source){sourceSession=source.sessionVersion;return installWriterHost({...required(),...source});}
async function mountApi(source){if(apiHost)throw Error('PHASE1_API_ALREADY_MOUNTED');const config=required();const {createCurrentSessionAdapter}=require('./currentSession.cjs');apiHost=await composeApiHost({...config,...source,readCurrentSession:createCurrentSessionAdapter({sessionVersion:sourceSession})});return apiHost;}
function installLegacy({pool,sessionVersion,runtime,chatAccess}){required();const {createLegacyIsolation}=require('../staged-child-chat-api/legacyIsolation.cjs');const {lockLegacyContext}=require('../staged-legacy-chat-http/lockLegacyContext.cjs');const {createCurrentSessionAdapter}=require('./currentSession.cjs');const readCurrentSession=createCurrentSessionAdapter({sessionVersion});if(typeof runtime?.configure!=='function'||typeof chatAccess?.conversationAccess!=='function')throw Error('LEGACY_SOURCE_DEPENDENCIES_REQUIRED');runtime.configure({pool,readCurrentSession,guard:createLegacyIsolation({readCurrentSession}),lockContext:lockLegacyContext,conversationAccess:chatAccess.conversationAccess,enabled:true});}
function installLegacyMeetings({runtime}){if(typeof runtime?.configure!=='function')throw Error('LEGACY_MEETING_RUNTIME_REQUIRED');runtime.configure({enabled:true,assertAllFamilyReady:async()=>{require('./preflight.cjs').requireActivationEvidence(await required().readiness());return true;}});}
async function verifyGlobal({pool}){require('./preflight.cjs').requireActivationEvidence(await required().readiness());await require('./preflight.cjs').assertStartupSchema(pool);return require('./cohort.cjs').verifyGlobalCoverage(pool,required().releaseDigest);}
function startReaper(){if(!apiHost)throw Error('PHASE1_API_NOT_MOUNTED');if(reaper)throw Error('PHASE1_REAPER_ALREADY_STARTED');reaper=apiHost.startReaper();return reaper;}
function stopReaper(){reaper?.stop();reaper=undefined;}
module.exports={configure,installWriters,installLegacy,installLegacyMeetings,mountApi,verifyGlobal,startReaper,stopReaper};
