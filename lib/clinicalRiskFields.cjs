'use strict';
// One serialization contract for the six existing detalles flags. No diagnosis inference.
const RISK_FIELDS = Object.freeze(['hiperactividad', 'ansiedad', 'crisis_autolesion', 'epilepsia', 'trastorno_sueno', 'problemas_alimentacion']);
const PROVENANCE_KEY = 'risk_field_provenance';
const own = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
function fail(message, code = 'INVALID_RISK_FIELDS', status = 400) {
  throw Object.assign(new Error(message), { code, status });
}
function isRecord(value) { return !!value && typeof value === 'object' && !Array.isArray(value) && Object.prototype.toString.call(value) === '[object Object]'; }
function strictRiskAnswer(value, field) {
  if (value === null) return null;
  if (value === 'not_applicable') return 'not_applicable';
  if (value === true || value === 1 || value === '1' || value === 'true') return true;
  if (value === false || value === 0 || value === '0' || value === 'false') return false;
  fail(`Valor inválido para ${field || 'riesgo'}: usa Sí, No, No aplica o No informado.`);
}
function readValue(value) { try { return strictRiskAnswer(value); } catch { return null; } }
function riskFieldsView(details) {
  const value = isRecord(details) ? details : {};
  return Object.fromEntries(RISK_FIELDS.map(key => [key, readValue(value[key])]));
}
function extractRiskPatch(details, { onlyRiskFields = false } = {}) {
  if (details === undefined) return {};
  if (!isRecord(details)) fail('detalles debe ser un objeto.');
  if (onlyRiskFields && Object.keys(details).some(key => !RISK_FIELDS.includes(key))) fail('Sólo se pueden modificar los seis campos de riesgo.');
  return Object.fromEntries(RISK_FIELDS.filter(key => own(details, key)).map(key => [key, strictRiskAnswer(details[key], key)]));
}
function mergeRiskDetails(previous, incoming, { source, actorId, recordedAt = new Date().toISOString() } = {}) {
  if (!isRecord(previous)) fail('No se pueden sobrescribir detalles inválidos.', 'INVALID_STORED_DETAILS', 409);
  const patch = extractRiskPatch(incoming);
  if (!['parent_report', 'therapist_review', 'admin_review'].includes(source) || !/^[1-9]\d{0,18}$/.test(String(actorId)) || !Number.isFinite(Date.parse(recordedAt))) fail('Procedencia inválida.');
  const result = { ...previous };
  if (!Object.keys(patch).length) return result;
  if (own(previous, PROVENANCE_KEY) && !isRecord(previous[PROVENANCE_KEY])) fail('No se puede reemplazar la procedencia inválida.', 'INVALID_STORED_PROVENANCE', 409);
  const provenance = { ...(previous[PROVENANCE_KEY] || {}) };
  for (const [key, value] of Object.entries(patch)) {
    result[key] = value;
    provenance[key] = { source, actor_id: String(actorId), recorded_at: recordedAt };
  }
  result[PROVENANCE_KEY] = provenance;
  return result;
}
function parseStoredDetails(value) {
  if (value == null) return {};
  let parsed = value;
  if (typeof value === 'string') {
    try { parsed = JSON.parse(value); } catch { fail('Los detalles guardados requieren revisión.', 'INVALID_STORED_DETAILS', 409); }
  }
  if (!isRecord(parsed)) fail('Los detalles guardados requieren revisión.', 'INVALID_STORED_DETAILS', 409);
  return parsed;
}
module.exports = { RISK_FIELDS, PROVENANCE_KEY, strictRiskAnswer, riskFieldsView, extractRiskPatch, mergeRiskDetails, parseStoredDetails, isRecord };
