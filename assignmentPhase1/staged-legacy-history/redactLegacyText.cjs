'use strict';
// Pure shared legacy DTO boundary, extracted from the reviewed continuity reader.
// These old reusable storage URLs are not authenticated download capabilities.
// Ordinary authored non-storage links remain text. No source data is changed.
function redactLegacyText(value) {
  if (value === null) return null;
  if (typeof value !== 'string') throw Error('LEGACY_TEXT_INVALID');
  return value.replace(/https?:\/\/[a-z0-9.-]+\.blob\.core\.windows\.net\/[^\s<>"']+/gi,
    '[enlace anterior no disponible]');
}
module.exports = {redactLegacyText};
