'use strict';
const {createHash}=require('node:crypto');
const {parseDate}=require('../utils/age');
function nativeOnboardingRequest({clientId,parentUserId,date,catalogRevision}){
 if(!Number.isSafeInteger(clientId)||clientId<=0||!Number.isSafeInteger(parentUserId)||parentUserId<=0||
    !parseDate(date)||typeof catalogRevision!=='string'||!/^[a-f0-9]{64}$/.test(catalogRevision))throw new Error('INVALID_ONBOARDING_SCOPE');
 return Object.freeze({onboarding_contract_version:2,catalog_revision:catalogRevision,client_id:clientId,parent_user_id:parentUserId,
   operation_id:'onboarding_v2_'+createHash('sha256').update(JSON.stringify(['native-onboarding-v2',clientId,parentUserId,date,catalogRevision])).digest('hex').slice(0,48),fecha:date});
}
function initializationAttemptId({parentUserId,date}){
 if(!Number.isSafeInteger(parentUserId)||parentUserId<=0||!parseDate(date))throw new Error('INVALID_INITIALIZATION_SCOPE');
 // Quick profile creates/updates one child per authenticated parent. This
 // pre-catalog marker is not a clinical operation or assignment identifier.
 return 'onboarding_init_v2_'+createHash('sha256').update(JSON.stringify(['quick-profile-init-v2',parentUserId,date])).digest('hex').slice(0,44);
}
module.exports={nativeOnboardingRequest,initializationAttemptId};
