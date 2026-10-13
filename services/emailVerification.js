'use strict';
const crypto = require('node:crypto');
const { jwtSecret } = require('../config/jwt');
const generateOTP = () => crypto.randomInt(100000, 1000000).toString();
const PURPOSES = new Set(['email_verification', 'pending_password_reset']);
const TTL = 15 * 60 * 1000;
function metadata(user) {
  if (!user.metadata) return {};
  const parsed = typeof user.metadata === 'string' ? JSON.parse(user.metadata) : user.metadata;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('INVALID_METADATA');
  return parsed;
}
function digest(user, purpose, salt, code, binding = '') {
  if (!PURPOSES.has(purpose) || !jwtSecret) throw new Error('AUTH_CONFIGURATION_REQUIRED');
  return crypto.createHmac('sha256', jwtSecret).update(JSON.stringify(['otp-v1', String(user.id), user.email.toLowerCase(), purpose, salt, code, binding])).digest('hex');
}
async function persist(conn, user, purpose, value) {
  if (!PURPOSES.has(purpose)) throw new Error('INVALID_PURPOSE');
  const path = `$.auth_challenges.${purpose}`;
  // Caller must hold users row lock until transaction commits. Updating only this
  // path avoids clobbering unrelated profile/location/social metadata.
  await conn.execute("UPDATE users SET metadata = JSON_SET(COALESCE(metadata, '{}'), '$.auth_challenges', COALESCE(JSON_EXTRACT(metadata, '$.auth_challenges'), JSON_OBJECT())) WHERE id = ?", [user.id]);
  await conn.execute("UPDATE users SET metadata = JSON_SET(COALESCE(metadata, '{}'), ?, JSON_EXTRACT(?, '$')) WHERE id = ?", [path, JSON.stringify(value), user.id]);
  const meta = metadata(user);
  user.metadata = { ...meta, auth_challenges: { ...(meta.auth_challenges || {}), [purpose]: value } };
}
async function issue(conn, user, purpose, deliver, now = Date.now(), binding = '') {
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
  const challenge = metadata(user).auth_challenges?.[purpose];
  if (!challenge || challenge.used || challenge.expiresAt <= now || challenge.attempts >= 5) return false;
  challenge.attempts += 1;
  const actual = digest(user, purpose, challenge.salt, typeof code === 'string' ? code : '', binding);
  const valid = challenge.binding === binding && /^\d{6}$/.test(code) && typeof challenge.hash === 'string' && /^[a-f0-9]{64}$/.test(challenge.hash) && crypto.timingSafeEqual(Buffer.from(actual, 'hex'), Buffer.from(challenge.hash, 'hex'));
  if (valid || challenge.attempts >= 5) challenge.used = true;
  await persist(conn, user, purpose, challenge);
  return valid;
}
function credentialBinding(user) {
  if (!jwtSecret || typeof user.password !== 'string') throw new Error('AUTH_CONFIGURATION_REQUIRED');
  return crypto.createHmac('sha256', jwtSecret).update(JSON.stringify(['pending-reset-credential-v1', String(user.id), user.password])).digest('hex');
}
async function invalidate(conn, user, purpose) {
  const challenge = metadata(user).auth_challenges?.[purpose];
  if (challenge && !challenge.used) await persist(conn, user, purpose, { ...challenge, used: true });
}
function validPassword(password) { return typeof password === 'string' && password.length >= 8 && Buffer.byteLength(password, 'utf8') <= 72 && !password.includes('\0'); }
function normalizeEmail(value) { return typeof value === 'string' && value.trim().length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim()) ? value.trim().toLowerCase() : null; }
module.exports = { issue, consume, invalidate, credentialBinding, metadata, validPassword, normalizeEmail };
