'use strict';
function readinessState(raw) {
  // Exact values only; presence, strings and environment variables are not gates.
  const checks = {
    writerProtocol: raw?.writerProtocol === 1,
    auditSchema: raw?.auditSchema === 1,
    accessPolicy: raw?.accessPolicy === 1,
    engineValidated: raw?.engineValidated === true,
    phase1SingleChild: raw?.phase1SingleChild === true,
    allAssignmentWritersCoordinated: raw?.allAssignmentWritersCoordinated === true,
    chatCohortReady: raw?.chatCohortReady === true,
    legacyBillingCompatible: raw?.legacyBillingCompatible === true,
    nativeOnboardingCompatible: raw?.nativeOnboardingCompatible === true,
    callsCompatible: raw?.callsCompatible === true,
    schemaValidated: raw?.schemaValidated === true,
    currentBaselineValidated: raw?.currentBaselineValidated === true
  };
  return {checks, enabled: Object.values(checks).every(value => value === true)};
}
module.exports={readinessState};
