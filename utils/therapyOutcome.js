"use strict";
// Successful profile creation is separate from a verified clinical assignment.
const PENDING_MESSAGE = 'Perfil creado. La terapia está pendiente de revisión; no necesitas repetir el registro.';
function therapyOutcome(data) {
  const therapy = data && data.terapia;
  const ready = data && data.status === 'success' && !data.error && therapy &&
    Number.isSafeInteger(therapy.id) && therapy.id > 0 &&
    typeof therapy.nombre === 'string' && therapy.nombre.trim() !== '' &&
    typeof therapy.codigo === 'string' && therapy.codigo.trim() !== '' &&
    therapy.namespace === 'enfoques_terapeuticos_v1' && Array.isArray(data.actividades);
  if (!ready) return { terapia: null, actividades: [], confianza: null,
    nivel_personalizacion: null, therapy_status: 'pending_review', message: PENDING_MESSAGE };
  return { terapia: therapy, actividades: data.actividades,
    confianza: typeof data.confianza === 'number' && Number.isFinite(data.confianza) ? data.confianza : null,
    nivel_personalizacion: data.nivel_personalizacion || null,
    therapy_status: 'ready', message: 'Perfil creado. Tu terapia está lista.' };
}
const {readCommittedReceipt,readPendingReceipt,PENDING_STATES}=require('../lib/therapyMasterContract.cjs');
function pendingTherapyOutcomeV2({state='retryable_error',reason='ONBOARDING_UNAVAILABLE',next_action='retry_same_operation',
  clientId=null,parentUserId=null,date=null,operationId=null,catalogRevision=null}={}) {
  if(!PENDING_STATES.includes(state))throw new Error('PENDING_STATE_INVALID');
  return {onboarding_contract_version:2,status:'pending',onboarding_state:state,
    success:false,profile_saved:true,onboarding_completed:false,assignment_committed:false,routine_committed:false,state_persisted:false,
    client_profile_id:clientId,parent_user_id:parentUserId,fecha:date,operation_id:operationId,catalog_revision:catalogRevision,
    therapy_status:'pending_review',therapy:null,routine_ids:[],reason,next_action,
    message:'Perfil guardado. El onboarding sigue pendiente; no necesitas repetir el registro.'};
}
function therapyOutcomeV2(data,request,catalog) {
  const receipt=data?.status==='committed'?readCommittedReceipt(data,request,catalog):readPendingReceipt(data,request,catalog);
  const {committed,...fields}=receipt;
  return {...fields,success:committed,onboarding_completed:committed,
    message:committed?'Perfil, terapia y rutina confirmados.':'Perfil guardado. El onboarding sigue pendiente; no necesitas repetir el registro.'};
}
module.exports = { therapyOutcome,therapyOutcomeV2,pendingTherapyOutcomeV2 };
