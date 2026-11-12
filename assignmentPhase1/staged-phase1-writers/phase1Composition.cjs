'use strict';
// Explicit source-backed composition. No imports of config, database drivers,
// providers or servers. The host must install before loading a controller.
const {createPhase1AssignmentProtocol,appendPhase1Audit}=require('./phase1AssignmentProtocol.cjs');
const {authorizePhase1Actor}=require('./phase1AssignmentActor.cjs');
const {createChildChatCore}=require('../staged-child-chat/childChatCore.cjs');
const {guardTherapistAssignment}=require('../staged-writer-protocol/review-fixtures-NONINSTALLABLE/api1/services/therapistAssignmentCapacity.js');
function composePhase1Protocol({readiness,assertCohortReady,readCurrentSession,afterRotateAssignmentEpoch}={}){
 if(afterRotateAssignmentEpoch!==undefined&&typeof afterRotateAssignmentEpoch!=='function')throw new TypeError('PHASE1_ROTATION_HOOK_INVALID');
 const core=createChildChatCore({readCurrentSession});
 const rotateAssignmentEpoch=async(conn,input)=>{const result=await core.rotateAssignmentEpoch(conn,input);if(afterRotateAssignmentEpoch)await afterRotateAssignmentEpoch(conn,{input,result});return result;};
 return createPhase1AssignmentProtocol({readiness,assertCohortReady,authorizeActor:authorizePhase1Actor,appendAudit:appendPhase1Audit,
  guardTherapistAssignment,readAssignmentEpoch:core.readAssignmentEpoch,rotateAssignmentEpoch});
}
function installPhase1Runtime({runtime,...options}={}){
 if(!runtime||typeof runtime.install!=='function')throw new TypeError('PHASE1_RUNTIME_REQUIRED');
 const protocol=composePhase1Protocol(options);runtime.install(protocol);return protocol;
}
module.exports={composePhase1Protocol,installPhase1Runtime};
