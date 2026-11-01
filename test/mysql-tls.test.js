'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const tls = require('node:tls');
const mysqlTls = require('../config/mysqlTls');

test('MySQL TLS requires certificate and hostname verification, TLS1.2 minimum, default trusted roots', () => {
  assert.deepEqual(mysqlTls({ DB_HOST:'db.example.test', }), { rejectUnauthorized: true, verifyIdentity: true, minVersion: 'TLSv1.2' });
  assert.throws(() => mysqlTls({ DB_HOST:'db.example.test',  NODE_TLS_REJECT_UNAUTHORIZED: '0' }), /MYSQL_TLS_VERIFICATION_REQUIRED/);
  for (const DB_HOST of [undefined, '', '127.0.0.1', '::1', 'https://example.test', 'example.test:3306']) {
    assert.throws(() => mysqlTls({ DB_HOST:'db.example.test',  DB_HOST }), /MYSQL_TLS_HOSTNAME_REQUIRED/);
  }
});
test('explicit public CA bundle validates before startup; missing/malformed input fails without disclosure', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mysql-tls-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'public-ca.pem');
  fs.writeFileSync(file, tls.rootCertificates[0]);
  assert.equal(mysqlTls({ DB_HOST:'db.example.test',  DB_SSL_CA_FILE: file }).ca, tls.rootCertificates[0]);
  for (const value of ['', 'private-placeholder', '-----BEGIN CERTIFICATE-----\nbroken\n-----END CERTIFICATE-----']) {
    fs.writeFileSync(file, value);
    assert.throws(() => mysqlTls({ DB_HOST:'db.example.test',  DB_SSL_CA_FILE: file }), error => error.code === 'MYSQL_TLS_CA_INVALID' && error.message === 'MYSQL_TLS_CA_INVALID');
  }
  assert.throws(() => mysqlTls({ DB_HOST:'db.example.test',  DB_SSL_CA_FILE: path.join(dir, 'absent') }), /MYSQL_TLS_CA_INVALID/);
});
test('application pool receives verified TLS; unsafe startup configuration prevents pool creation', () => {
  const source = fs.readFileSync(require.resolve('../config/db'), 'utf8');
  for (const insecure of [false, true]) {
    let options;
    const env = { DB_HOST: 'example.mysql.database.azure.com', DB_NAME: 'synthetic', ...(insecure ? { NODE_TLS_REJECT_UNAUTHORIZED: '0' } : {}) };
    const run = () => vm.runInNewContext(source, { module: { exports: {} }, process: { env }, require(name) {
      if (name === 'dotenv') return { config() {} };
      if (name === './mysqlTls') return () => mysqlTls(env);
      if (name === 'mysql2/promise') return { createPool(value) { options = value; return {}; } };
      throw Error('Unexpected dependency');
    } });
    if (insecure) { assert.throws(run, /MYSQL_TLS_VERIFICATION_REQUIRED/); assert.equal(options, undefined); }
    else { run(); assert.equal(options.ssl.verifyIdentity, true); assert.equal(options.ssl.rejectUnauthorized, true); assert.equal(options.ssl.minVersion, 'TLSv1.2'); }
  }
});
