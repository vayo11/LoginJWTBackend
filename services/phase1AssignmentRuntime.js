'use strict';
// Explicit host installation required. Importing this module enables nothing.
// No environment flags, config/database import, default actors or readiness.
let installed;
const methods=['begin','capture','captureByChild','recordVerifiedPayment','bindProfileChild','profileSubscriptionState','cancelAssignment','assign','ensureEpoch','finish','commit','rollback','release','discard'];
function assertConfigured(){if(!installed)throw Object.assign(Error('PHASE1_RUNTIME_UNCONFIGURED'),{status:503,code:'PHASE1_RUNTIME_UNCONFIGURED'});return true;}
function install(protocol){if(installed)throw Error('PHASE1_RUNTIME_ALREADY_INSTALLED');if(methods.some(key=>typeof protocol?.[key]!=='function'))throw TypeError('PHASE1_REVIEWED_PROTOCOL_REQUIRED');installed=protocol;}
module.exports=Object.freeze({install,assertConfigured,...Object.fromEntries(methods.map(key=>[key,(...args)=>{assertConfigured();return installed[key](...args); }]))});
