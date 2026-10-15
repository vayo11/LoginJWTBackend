'use strict';
const crypto = require('node:crypto');
const { jwtSecret } = require('../config/jwt');
const generateOTP = () => crypto.randomInt(100000, 1000000).toString();
const PURPOSES = new Set(['email_verification', 'pending_password_reset', 'password_reset']);
const TTL = 15 * 60 * 1000;
function metadata(user) {
  if (user.metadata === null || user.metadata === undefined) return {}; // SQL guard disambiguates SQL NULL from JSON null.
  const parsed = typeof user.metadata === 'string' ? JSON.parse(user.metadata) : user.metadata;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('INVALID_METADATA');
  if (Object.prototype.hasOwnProperty.call(parsed, 'auth_challenges') && (!parsed.auth_challenges || typeof parsed.auth_challenges !== 'object' || Array.isArray(parsed.auth_challenges))) throw new Error('INVALID_METADATA');
  return parsed;
}
function digest(user, purpose, salt, code, binding = '') {
  if (!PURPOSES.has(purpose) || !jwtSecret) throw new Error('AUTH_CONFIGURATION_REQUIRED');
  return crypto.createHmac('sha256', jwtSecret).update(JSON.stringify(['otp-v1', String(user.id), user.email.toLowerCase(), purpose, salt, code, binding])).digest('hex');
}
async function persist(conn, user, purpose, value) {
  if (!PURPOSES.has(purpose)) throw new Error('INVALID_PURPOSE');
  const path = `$.auth_challenges.${purpose}`;
  metadata(user); // Reject known malformed documents without replacing unrelated data.
  // Caller must hold users row lock until transaction commits. Updating only this
  // path avoids clobbering unrelated profile/location/social metadata.
  const [initialized] = await conn.execute("UPDATE users SET metadata = JSON_SET(COALESCE(metadata, '{}'), '$.auth_challenges', COALESCE(JSON_EXTRACT(metadata, '$.auth_challenges'), JSON_OBJECT())) WHERE id = ? AND (metadata IS NULL OR JSON_TYPE(metadata) = 'OBJECT') AND (JSON_EXTRACT(metadata, '$.auth_challenges') IS NULL OR JSON_TYPE(JSON_EXTRACT(metadata, '$.auth_challenges')) = 'OBJECT')", [user.id]);
  if (initialized.affectedRows !== 1) throw new Error('CHALLENGE_METADATA_WRITE_FAILED');
  const [written] = await conn.execute("UPDATE users SET metadata = JSON_SET(COALESCE(metadata, '{}'), ?, JSON_EXTRACT(?, '$')) WHERE id = ? AND JSON_TYPE(metadata) = 'OBJECT' AND JSON_TYPE(JSON_EXTRACT(metadata, '$.auth_challenges')) = 'OBJECT'", [path, JSON.stringify(value), user.id]);
  if (written.affectedRows !== 1) throw new Error('CHALLENGE_METADATA_WRITE_FAILED');
  const meta = metadata(user);
  user.metadata = { ...meta, auth_challenges: { ...(meta.auth_challenges || {}), [purpose]: value } };
}
async function issue(conn, user, purpose, deliver, now = Date.now(), binding = '') {
  if (!PURPOSES.has(purpose) || (purpose !== 'email_verification' && !/^[a-f0-9]{64}$/.test(binding))) throw new Error('INVALID_PURPOSE_BINDING');
  const previous = metadata(user).auth_challenges?.[purpose];
  if (previous && (now - previous.sentAt < 60000 || (now - previous.windowStart < 3600000 && previous.issued >= 5))) {
    return { sent: false, throttled: true };
  }
  const code = generateOTP();
  const salt = crypto.randomBytes(16).toString('hex');
  const inWindow = previous && now - previous.windowStart < 3600000;
  const challenge = { hash: digest(user, purpose, salt, code, binding), binding, salt, expiresAt: now + TTL, attempts: 0, used: false, sentAt: now, windowStart: inWindow ? previous.windowStart : now, issued: inWindow ? previous.issued + 1 : 1 };
  // Delivery occurs while holding the row lock. A rejected/uncertain send does
  // not replace a working challenge. Never equate provider acceptance to inbox delivery.
  let result;
  let timer;
  try {
    result = await Promise.race([
      Promise.resolve().then(() => deliver(code)),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('DELIVERY_TIMEOUT')), 8000); }),
    ]);
  } catch { throw Object.assign(new Error('DELIVERY_UNAVAILABLE'), { code: 'DELIVERY_UNAVAILABLE' }); }
  finally { clearTimeout(timer); }
  if (!result || result.success !== true) throw Object.assign(new Error('DELIVERY_UNAVAILABLE'), { code: 'DELIVERY_UNAVAILABLE' });
  await persist(conn, user, purpose, challenge);
  return { sent: true };
}
async function consume(conn, user, purpose, code, now = Date.now(), binding = '') {
  if (!PURPOSES.has(purpose) || (purpose !== 'email_verification' && !/^[a-f0-9]{64}$/.test(binding))) return false;
  const challenge = metadata(user).auth_challenges?.[purpose];
  if (!challenge || challenge.used || challenge.expiresAt <= now || challenge.attempts >= 5) return false;
  challenge.attempts += 1;
  const actual = digest(user, purpose, challenge.salt, typeof code === 'string' ? code : '', binding);
  const valid = challenge.binding === binding && /^\d{6}$/.test(code) && typeof challenge.hash === 'string' && /^[a-f0-9]{64}$/.test(challenge.hash) && crypto.timingSafeEqual(Buffer.from(actual, 'hex'), Buffer.from(challenge.hash, 'hex'));
  if (valid || challenge.attempts >= 5) challenge.used = true;
  await persist(conn, user, purpose, challenge);
  return valid;
}
function credentialBinding(user, purpose = 'pending_password_reset') {
  if (!jwtSecret || typeof user.password !== 'string') throw new Error('AUTH_CONFIGURATION_REQUIRED');
  const domain = purpose === 'pending_password_reset' ? 'pending-reset-credential-v1' : purpose === 'password_reset' ? 'password-reset-credential-v1' : null;
  if (!domain) throw new Error('INVALID_PURPOSE');
  return crypto.createHmac('sha256', jwtSecret).update(JSON.stringify([domain, String(user.id), user.password])).digest('hex');
}
async function invalidate(conn, user, purpose) {
  const challenge = metadata(user).auth_challenges?.[purpose];
  if (challenge && !challenge.used) await persist(conn, user, purpose, { ...challenge, used: true });
}
function validPassword(password) { return typeof password === 'string' && password.length >= 8 && Buffer.byteLength(password, 'utf8') <= 72 && !password.includes('\0'); }
function normalizeEmail(value) {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toLowerCase();
  return [...normalized].length <= 100 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized) ? normalized : null;
}
module.exports = { issue, consume, invalidate, credentialBinding, metadata, validPassword, normalizeEmail };
