'use strict';

function invalid() { return Object.assign(new Error('SESSION_STATE_INVALID'), { code: 'SESSION_STATE_INVALID' }); }
function version(value) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw invalid();
  return value;
}
function metadata(value) {
  // Callers reading SQL must CAST JSON AS CHAR to distinguish SQL NULL from
  // the JSON document null, which mysql2 otherwise also returns as JS null.
  if (value === null || value === undefined) return {};
  let parsed = value;
  if (typeof value === 'string') {
    try { parsed = JSON.parse(value); } catch { throw invalid(); }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw invalid();
  return parsed;
}
function fromMetadata(value) {
  const object = metadata(value);
  return Object.hasOwn(object, 'auth_session_version') ? version(object.auth_session_version) : 0;
}
function fromClaims(claims) {
  if (!claims || typeof claims !== 'object' || Array.isArray(claims)) throw invalid();
  return Object.hasOwn(claims, 'sv') ? version(claims.sv) : 0;
}
function userId(value) {
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value <= 0) throw invalid();
    return String(value);
  }
  if (typeof value !== 'string' || !/^[1-9][0-9]{0,19}$/.test(value) || BigInt(value) > 18446744073709551615n) throw invalid();
  return value;
}
async function readLocked(conn, id) {
  const key = userId(id);
  const [rows] = await conn.execute('SELECT CAST(id AS CHAR) AS id, CAST(metadata AS CHAR) AS metadata FROM users WHERE id = ? FOR UPDATE', [id]);
  if (rows.length !== 1 || userId(rows[0].id) !== key) throw invalid();
  return fromMetadata(rows[0].metadata);
}
// The caller owns a transaction spanning password/challenge writes and commit.
async function incrementLocked(conn, id, observed) {
  version(observed);
  const current = await readLocked(conn, id);
  if (current !== observed || current === Number.MAX_SAFE_INTEGER) throw invalid();
  const next = current + 1;
  const [result] = await conn.execute("UPDATE users SET metadata = JSON_SET(COALESCE(metadata, '{}'), '$.auth_session_version', ?) WHERE id = ?", [next, id]);
  if (result.affectedRows !== 1) throw invalid();
  return next;
}
// Current-session adapter used by the coordinated phase1 writer host.
// Signature verification remains with the existing authenticate middleware.
function unauthorized() {
  return Object.assign(new Error('INVALID_SESSION'), { code: 'INVALID_SESSION', status: 401 });
}
function accessClaims(claims) {
  try {
    const id = userId(claims?.id);
    fromClaims(claims);
    for (const key of ['purpose', 'token_use', 'token_type']) {
      if (Object.hasOwn(claims, key) && claims[key] !== 'access') throw unauthorized();
    }
    for (const key of ['sub', 'userId']) {
      if (Object.hasOwn(claims, key) && userId(claims[key]) !== id) throw unauthorized();
    }
    if (!Number.isFinite(claims.exp) || claims.exp <= Date.now() / 1000) throw unauthorized();
    return id;
  } catch { throw unauthorized(); }
}
async function readCurrent(conn, claims, { lock = false } = {}) {
  const id = accessClaims(claims);
  let rows;
  try {
    [rows] = await conn.execute('SELECT CAST(id AS CHAR) AS id, CAST(metadata AS CHAR) AS metadata FROM users WHERE id = ?' + (lock ? ' FOR UPDATE' : ''), [id]);
  } catch (error) {
    if (['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EPIPE', 'PROTOCOL_CONNECTION_LOST', 'PROTOCOL_ENQUEUE_AFTER_FATAL_ERROR', 'ER_CON_COUNT_ERROR', 'ER_SERVER_SHUTDOWN'].includes(error?.code)) {
      throw Object.assign(new Error('SESSION_UNAVAILABLE'), { code: 'SESSION_UNAVAILABLE', status: 503 });
    }
    throw error;
  }
  try {
    // Recheck identity, version and expiry after waiting for the parent row lock.
    if (rows.length !== 1 || userId(rows[0].id) !== accessClaims(claims) || fromMetadata(rows[0].metadata) !== fromClaims(claims)) throw unauthorized();
    return rows[0];
  } catch { throw unauthorized(); }
}
module.exports = { version, metadata, fromMetadata, fromClaims, userId, readLocked, incrementLocked, accessClaims, readCurrent };
