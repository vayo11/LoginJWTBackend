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
module.exports = { therapyOutcome };
