'use strict';
const fs = require('node:fs');
const tls = require('node:tls');
const { X509Certificate } = require('node:crypto');
const { isIP } = require('node:net');

// No insecure fallback. With no override, Node's trusted CA store is used.
function mysqlTls(env = process.env) {
  // mysql2 skips its hostname identity check for IP literals. Require a DNS host.
  if (typeof env.DB_HOST !== 'string' || !env.DB_HOST || isIP(env.DB_HOST) || /[:/\s]/.test(env.DB_HOST)) {
    throw Object.assign(new Error('MYSQL_TLS_HOSTNAME_REQUIRED'), { code: 'MYSQL_TLS_HOSTNAME_REQUIRED' });
  }
  if (env.NODE_TLS_REJECT_UNAUTHORIZED === '0') {
    throw Object.assign(new Error('MYSQL_TLS_VERIFICATION_REQUIRED'), { code: 'MYSQL_TLS_VERIFICATION_REQUIRED' });
  }
  const ssl = { rejectUnauthorized: true, verifyIdentity: true, minVersion: 'TLSv1.2' };
  if (env.DB_SSL_CA_FILE) {
    try {
      const ca = fs.readFileSync(env.DB_SSL_CA_FILE, 'utf8');
      const certificates = ca.match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g);
      if (!certificates?.length || ca.replace(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g, '').trim()) throw new Error();
      for (const certificate of certificates) new X509Certificate(certificate);
      tls.createSecureContext({ ca, minVersion: ssl.minVersion });
      ssl.ca = ca;
    } catch {
      // Do not expose paths, certificate contents or underlying filesystem errors.
      throw Object.assign(new Error('MYSQL_TLS_CA_INVALID'), { code: 'MYSQL_TLS_CA_INVALID' });
    }
  }
  return ssl;
}
module.exports = mysqlTls;
