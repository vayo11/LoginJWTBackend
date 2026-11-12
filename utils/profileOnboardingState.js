'use strict';
// Reader-only precedence: a legacy completion column cannot override a v2 pending marker.
function effectiveOnboardingCompleted(details, legacyValue) {
  if (!details || typeof details !== 'object' || !Object.prototype.hasOwnProperty.call(details, 'onboarding_v2')) return legacyValue === 1;
  const marker = details.onboarding_v2;
  const positive = value => Number.isSafeInteger(value) && value > 0;
  return !!marker && !Array.isArray(marker) && marker.state === 'complete' &&
    marker.profile_saved === true && marker.onboarding_completed === true &&
    positive(marker.assignment_revision) && positive(marker.routine_revision) &&
    Array.isArray(marker.routine_ids) && marker.routine_ids.length > 0 &&
    marker.routine_ids.every(positive) && new Set(marker.routine_ids).size === marker.routine_ids.length;
}
function storedOnboardingOutcomeV2(details,{clientId,parentUserId,date}) {
  const {pendingTherapyOutcomeV2}=require('./therapyOutcome');
  const a=details.therapy_assignment_v2, m=details.onboarding_v2;
  const positive=n=>Number.isSafeInteger(n)&&n>0;
  const assignment=!!a&&!Array.isArray(a)&&a.contract_version===2&&a.namespace==='autismo_amigo.therapy.v2'&&
    a.client_profile_id===clientId&&a.assignment_committed===true&&a.planning_only===false&&
    positive(a.assignment_revision)&&/^[A-Z][A-Z0-9_]{0,19}$/.test(a.code||'')&&/^[a-f0-9]{64}$/.test(a.catalog_revision||'');
  const complete=assignment&&effectiveOnboardingCompleted(details,0)&&m.assignment_revision===a.assignment_revision;
  const result=pendingTherapyOutcomeV2({state:'needs_reconciliation',reason:'NATIVE_WRITER_DISABLED',next_action:'review_saved_onboarding',clientId,parentUserId,date});
  if(!complete)return {...result,state_persisted:false,assignment_committed:assignment,existing_state_preserved:true};
  return {...result,status:'existing',success:true,onboarding_state:'complete',onboarding_completed:true,
    assignment_committed:true,routine_committed:true,routine_ids:[...m.routine_ids],existing_receipt_readonly:true,
    state_persisted:true,reason:null,next_action:'none',therapy_status:'assigned',catalog_revision:a.catalog_revision,
    message:'Perfil guardado. Se conserva el inicio funcional confirmado anteriormente.'};
}
module.exports = { effectiveOnboardingCompleted, storedOnboardingOutcomeV2 };
