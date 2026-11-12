'use strict';
// LOCAL PREPARATION. No import starts servers, timers, providers or migrations.
const {requireActivationEvidence,assertStartupSchema}=require('./preflight.cjs');
const {createCurrentSessionAdapter}=require('./currentSession.cjs');
const {assertCohortReady,assertGlobalCohortReady,verifyGlobalCoverage,assertRuntimeCohortReady}=require('./cohort.cjs');
const {installPhase1Runtime}=require('../staged-phase1-writers/phase1Composition.cjs');
const {readinessState,createAssignmentApi}=require('../staged-assignment-api/assignmentApi.cjs');
const {createAssignmentRouter}=require('../staged-assignment-api/isolatedRouter.cjs');
const {guardTherapistAssignment}=require('../staged-writer-protocol/review-fixtures-NONINSTALLABLE/api1/services/therapistAssignmentCapacity.js');
const {createChildChatCore}=require('../staged-child-chat/childChatCore.cjs');
const {createAttachmentChat}=require('../staged-scoped-attachments/createAttachmentChat.cjs');
const {createPrivateAttachmentStore}=require('../staged-private-attachments/privateAttachmentStore.cjs');
const {createScopedMeetingApi}=require('../staged-scoped-meetings/scopedMeetingApi.cjs');
const {createScopedMeetingRouter}=require('../staged-scoped-meetings/isolatedMeetingRouter.cjs');
const {createExistingMeetingVideoPolicy}=require('../staged-scoped-meetings/existingMeetingVideoPolicy.cjs');
const {createScopedCallService}=require('../staged-scoped-calls/scopedCallService.cjs');
const {createCurrentRelationshipCallPolicy}=require('../staged-scoped-calls/currentRelationshipCallPolicy.cjs');
const {mountScopedCallBridge,startApiCallLeaseReaper,createHttpSocketBindingResolver}=require('../staged-scoped-calls/scopedCallHttpBridge.cjs');
const {createLegacyHistory}=require('../staged-legacy-history/legacyHistory.cjs');
const {createLegacyHistoryRouter}=require('../staged-legacy-history/isolatedRouter.cjs');
const {installLegacyOutboxHost}=require('../staged-scoped-push/legacyOutboxHost.cjs');
const {createChatNoticeRouter}=require('../staged-scoped-chat-notifications/httpBridge.cjs');
const {createMeetingNoticeRouter}=require('../staged-scoped-meeting-notifications/httpBridge.cjs');
const {createLegacyPublicAttachmentStore}=require('../staged-legacy-continuity/legacyPublicAttachmentStore.cjs');
const {createLegacyContinuity}=require('../staged-legacy-continuity/legacyContinuity.cjs');
const {createLegacyContinuityRouter}=require('../staged-legacy-continuity/isolatedRouter.cjs');
const {archiveRevokedLegacyContinuity}=require('../staged-legacy-continuity/metadata.cjs');
const ROUTES=Object.freeze({continuity:'/api/auth/legacy-continuity',chat:'/api/auth/child-chat',meetings:'/api/auth/scoped-meetings',calls:'/api/auth/scoped-call-bridge',history:'/api/auth/legacy-history',assignment:'/api/auth',notice:'/api/auth/internal/assignment-phase1',chatNotice:'/api/auth/internal/assignment-phase1',socketBinding:'/scoped-socket-binding',namespace:'/child-epoch'});
function installWriterHost({runtime,sessionVersion,readiness,releaseDigest}={}){
 if(!/^[0-9a-f]{64}$/.test(releaseDigest))throw Error('PHASE1_RELEASE_DIGEST_REQUIRED');
 const readCurrentSession=createCurrentSessionAdapter({sessionVersion});
 const protocol=installPhase1Runtime({runtime,readiness,afterRotateAssignmentEpoch:(conn,{input})=>archiveRevokedLegacyContinuity(conn,{childId:input.childId}),assertCohortReady:(conn,input)=>assertRuntimeCohortReady(conn,{...input,releaseDigest}),readCurrentSession});
 return {protocol,readCurrentSession};
}
async function composeApiHost({app,Router,authenticate,pool,readCurrentSession,readiness,privateContainer,legacyPublicContainer,createAnonymousLegacyBlobClient,multer,scan,resolveVerifiedSocket,enqueueScopedNotice,fetchImpl=globalThis.fetch,releaseDigest,adminAuth,socketBaseUrl,webhookSecret}={}){
 if(typeof app?.use!=='function'||typeof readiness!=='function')throw Error('PHASE1_HOST_DEPENDENCIES_REQUIRED');
 const state=await readiness();if(!readinessState(state).enabled)throw Error('PHASE1_STARTUP_PREREQUISITES_UNVERIFIED');requireActivationEvidence(state);
 // Read-only ACL check against a dedicated existing-config container. Never create,
 // set ACL, mint credentials or substitute the public legacy upload helper.
 if(!privateContainer||typeof privateContainer.getAccessPolicy!=='function')throw Error('PRIVATE_CONTAINER_REQUIRED');
 const acl=await privateContainer.getAccessPolicy();if(!acl||acl.blobPublicAccess!==undefined)throw Error('PRIVATE_CONTAINER_REQUIRED');
 await assertStartupSchema(pool);
 await verifyGlobalCoverage(pool,releaseDigest);
 const core=createChildChatCore({readCurrentSession}),store=createPrivateAttachmentStore({container:privateContainer});
 const meetings=createScopedMeetingApi({pool,core,readCurrentSession,authorizeVideoPolicy:createExistingMeetingVideoPolicy({core,readCurrentSession}),enqueueScopedNotice,coordinatedReady:true,legacySchedulePolicy:'current-parent-approved-v1'});
 const calls=createScopedCallService({pool,core,readCurrentSession,authorizeCallPolicy:createCurrentRelationshipCallPolicy({core}),authorizeMeetingCall:meetings.authorizeMeetingCall,coordinatedReady:true});
 const chat=createAttachmentChat({pool,core,readCurrentSession,store,scan,multer,Router,authenticate,coordinatedReady:true,scopedCallsReady:true,scopedAttachmentsReady:true});
 const continuity=createLegacyContinuity({pool,core,readCurrentSession,coordinatedReady:true,legacyMediaStore:legacyPublicContainer&&createAnonymousLegacyBlobClient?createLegacyPublicAttachmentStore({container:legacyPublicContainer,createAnonymousBlobClient:createAnonymousLegacyBlobClient}):undefined});
 const history=createLegacyHistory({pool,coordinatedReady:true});
 const callRouter=mountScopedCallBridge({router:Router(),authenticate,service:calls,readMode:chat.api.mode,resolveVerifiedSocket:resolveVerifiedSocket||createHttpSocketBindingResolver({socketBindingBaseUrl:socketBaseUrl.replace(/\/$/,'')+'/scoped-socket-binding',fetchImpl})});
 const assignment=createAssignmentApi({pool,auth:adminAuth,readiness,assertCohortReady:(conn,input)=>assertRuntimeCohortReady(conn,{...input,releaseDigest}),guardTherapistAssignment,readAssignmentEpoch:core.readAssignmentEpoch,rotateAssignmentEpoch:async(conn,input)=>{const result=await core.rotateAssignmentEpoch(conn,input);await archiveRevokedLegacyContinuity(conn,{childId:input.childId});return result;}});
 const routers={chatNotice:createChatNoticeRouter({express:{Router},db:pool,socketBaseUrl,webhookSecret,fetchImpl}),continuity:createLegacyContinuityRouter({Router,authenticate,api:continuity}),notice:createMeetingNoticeRouter({express:{Router},db:pool,socketBaseUrl,webhookSecret,fetchImpl}),assignment:createAssignmentRouter({Router,authenticate:adminAuth.requireTherapistRegistrationAdmin,api:assignment}),chat:chat.router,meetings:createScopedMeetingRouter({Router,authenticate,api:meetings}),calls:callRouter,history:createLegacyHistoryRouter({Router,authenticate,api:history})};
 installLegacyOutboxHost(pool,{assertLegacyRetirementReady:()=>verifyGlobalCoverage(pool,releaseDigest),assertReady:async()=>{if(!readinessState(await readiness()).enabled)throw Error('PHASE1_READINESS_LOST');},fetchImpl});
 for(const [key,router]of Object.entries(routers))app.use(ROUTES[key],router);
 // No timer until caller's existing start() has completed all prerequisites.
 return {core,assignment,chat:chat.api,meetings,calls,history,continuity,routers,startReaper:options=>startApiCallLeaseReaper({service:calls,...options})};
}
module.exports={ROUTES,installWriterHost,composeApiHost};
