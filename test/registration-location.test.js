'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { loadVerificationServices } = require('./verification-test-loader');
const { createLocationCatalogService, LocationError } = require('../services/locationCatalog');
const { catalog, validLocation } = require('./location.fixture');

// Model RFC 7396 JSON_MERGE_PATCH accurately: nested objects are merged and
// null members are removed. This differs from replacing one JSON_SET path.
function mergePatch(target, patch) {
  const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  if (!object(patch)) return structuredClone(patch);
  const result = object(target) ? structuredClone(target) : {};
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) delete result[key];
    else result[key] = mergePatch(result[key], value);
  }
  return result;
}

function createHarness({ existingUser = null, failOnSql = () => false, locationUpdateAffectedRows = 1 } = {}) {
  const calls = { connections: 0, execute: [], emails: [], releases: 0, commits: 0, errors: [], passwordChecks: 0 };
  const account = { id: 42, email: credentials.correo, name: credentials.usuario, status: 'inactive', is_verified: 0, user_type: 'parent', ...existingUser, metadata: structuredClone(existingUser?.metadata || {}), settings: {} };
  let inserted = false;
  const connection = {
    beginTransaction: async () => {}, rollback: async () => {},
    commit: async () => { calls.commits++; }, release: () => { calls.releases++; },
    execute: async (sql, params = []) => {
      calls.execute.push({ sql, params });
      if (sql.startsWith('SELECT CAST(id AS CHAR) AS id, CAST(metadata AS CHAR) AS metadata FROM users')) return [[{id:String(account.id),metadata:JSON.stringify(account.metadata)}]];
      if (sql.includes("'$.auth_session_version', ?")) { account.metadata.auth_session_version=params[0]; return [{affectedRows:1}]; }
      if (sql.startsWith('SELECT GET_LOCK')) return [[{acquired: 1}]];
      if (sql.startsWith('SELECT RELEASE_LOCK')) return [[{released: 1}]];
      if (failOnSql(sql)) {
        const error = new Error(`SQL failed with private data: ${JSON.stringify(params)}`);
        error.code = 'ER_TEST_FAILURE';
        error.sql = `${sql} ${JSON.stringify(params)}`;
        throw error;
      }
      if (sql === 'SELECT id FROM users WHERE LOWER(email) = ?') return [existingUser || inserted ? [{id: account.id}] : []];
      if (sql.startsWith('SELECT id, email, name, password, status, user_type, is_verified, CAST(metadata AS CHAR) AS metadata')) return [existingUser || inserted ? [{...account, metadata: JSON.stringify(account.metadata)}] : []];
      if (sql.startsWith('INSERT INTO users')) {
        inserted = true;
        [account.email, account.name, account.password, account.status, account.user_type, account.is_verified] = params;
        account.metadata = JSON.parse(params[6]);
        return [{ insertId: account.id }];
      }
      if (sql.includes('SELECT * FROM verification_codes')) return [[{ id: 7, user_id: account.id, name: 'Cuenta de prueba' }]];
      if (sql.startsWith('SELECT metadata, settings FROM users')) return [[{ metadata: account.metadata, settings: account.settings }]];
      if (sql.startsWith('UPDATE users SET password')) { account.password = params[0]; if (sql.includes('is_verified = 1')) { account.is_verified = 1; account.status = 'active'; } }
      if (sql.startsWith('SELECT s.*')) return [[]];
      if (sql.includes("'$.auth_challenges', COALESCE")) { account.metadata.auth_challenges ||= {}; return [{ affectedRows: 1 }]; }
      if (sql.includes("?, JSON_EXTRACT(?, '$')")) { const purpose = params[0].split('.').at(-1); account.metadata.auth_challenges ||= {}; account.metadata.auth_challenges[purpose] = JSON.parse(params[1]); return [{affectedRows: 1}]; }
      if (sql.includes('UPDATE users SET metadata = JSON_MERGE_PATCH')) {
        account.metadata = mergePatch(account.metadata, JSON.parse(params[0]));
      } else if (sql.startsWith('UPDATE users SET metadata = JSON_SET')) {
        // JSON_EXTRACT parses the bound document as JSON rather than inserting
        // an escaped JSON string. JSON_SET replaces the entire $.location value.
        assert.match(sql, /JSON_SET\(COALESCE\(metadata, '\{\}'\), '\$\.location', JSON_EXTRACT\(\?, '\$'\)\)/);
        assert.match(sql, /WHERE id = \? AND is_verified = 0$/);
        if (locationUpdateAffectedRows === 0) return [{ affectedRows: 0 }];
        account.metadata = { ...(account.metadata || {}), location: JSON.parse(params[0]) };
      } else if (sql.startsWith('UPDATE users SET metadata = ?')) account.metadata = JSON.parse(params[0]);
      if (sql.startsWith('SELECT id FROM subscription_plans')) return [[{ id: 1 }]];
      return [{ affectedRows: 1, insertId: 9 }];
    },
  };
  const locationService = createLocationCatalogService({ catalog, redisProvider: async () => null });
  const modules = {
    ...loadVerificationServices(),
    '../services/sessionVersion': require('../services/sessionVersion'),
    jsonwebtoken: { sign: () => 'test-token' }, bcryptjs: { hash: async () => 'test-hash',
      compare: async (password, hash) => { calls.passwordChecks++; return password === credentials.clave && hash === 'existing-test-hash'; } },
    '../config/db': { getConnection: async () => { calls.connections++; return connection; } },
    '../config/jwt': {}, axios: {},
    '@azure/storage-blob': { BlobServiceClient: { fromConnectionString: () => ({ getContainerClient: () => ({}) }) } },
    sharp: () => { throw new Error('Unexpected image operation'); },
    'google-auth-library': { OAuth2Client: class {} },
    '../services/emailService': {
      sendVerificationEmail: async (...args) => { calls.emails.push(args); return { success: true }; },
      sendWelcomeEmail: async () => ({ success: true }),
    },
    '../utils/codeGenerator': { generateOTP: () => '123456' },
    '../services/locationCatalog': { getLocationCatalog: () => locationService, LocationError },
  };
  const module = { exports: {} };
  const context = vm.createContext({ module, exports: module.exports, process: { env: {} },
    console: { log() {}, warn() {}, error(...args) { calls.errors.push(args); } }, Date, JSON, Object, Array, Buffer,
    require(name) { if (!(name in modules)) throw new Error(`Unexpected module: ${name}`); return modules[name]; },
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../controllers/auth.controller.js'), 'utf8'), context);
  return { controller: module.exports, calls, account };
}

function response() {
  return { statusCode: 200, status(value) { this.statusCode = value; return this; }, json(value) { this.body = value; return this; } };
}
const credentials = { correo: 'parent@example.test', usuario: 'Cuenta de prueba', clave: 'test-password-123' };

test('parent registration persists canonical location in the existing metadata insert, with no schema change', async () => {
  const { controller, calls, account } = createHarness();
  const res = response();
  await controller.registerWithVerification({ body: { ...credentials, location: validLocation } }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.requiresVerification, true);
  assert.equal(account.metadata.location.countryCode, 'PE');
  assert.equal(account.metadata.location.levels[2].code, '150101');
  assert.equal(account.metadata.location.addressLine, validLocation.addressLine);
  assert.equal(account.metadata.auth_provider, 'local');
  assert.equal(account.metadata.registration_completed, false);
  const insert = calls.execute.find(call => call.sql.startsWith('INSERT INTO users'));
  assert.equal(insert.params[4], 'parent');
  assert.ok(calls.execute.some(call => call.sql.startsWith('INSERT INTO userroles') && call.params[1] === 3));
  assert.ok(calls.execute.every(call => !/ALTER|CREATE TABLE/.test(call.sql)));
  assert.equal(calls.releases, 1);
  assert.ok(!JSON.stringify(res.body).includes(validLocation.addressLine));
  assert.ok(!JSON.stringify(calls.emails).includes(validLocation.addressLine));
});

test('legacy parent registration without location remains compatible', async () => {
  const { controller, account } = createHarness();
  const res = response();
  await controller.registerWithVerification({ body: credentials }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.requiresVerification, true);
  assert.equal(account.metadata.location, undefined);
});

test('invalid location is rejected before any database connection or email', async () => {
  const { controller, calls } = createHarness();
  const res = response();
  await controller.registerWithVerification({ body: { ...credentials, location: { ...validLocation, countryCode: 'CL' } } }, res);
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.code, 'INVALID_HIERARCHY');
  assert.equal(calls.connections, 0);
  assert.equal(calls.emails.length, 0);
});

test('repeat registration for an unverified account does not overwrite its stored location', async () => {
  const originalMetadata = { location: { addressLine: 'Existing private address' } };
  const { controller, calls } = createHarness({ existingUser: { id: 42, is_verified: 0, metadata: originalMetadata } });
  const res = response();
  await controller.registerWithVerification({ body: { ...credentials, location: validLocation } }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.requiresVerification, true);
  assert.ok(calls.execute.every(call => !call.sql.includes("'$.location'") && !call.sql.startsWith('INSERT INTO users')));
  assert.equal(originalMetadata.location.addressLine, 'Existing private address');
});

test('an unverified retry updates location only with the original password and preserves other metadata', async () => {
  const originalMetadata = { auth_provider: 'local', registration_completed: false, customSetting: 'keep',
    location: { addressLine: 'Old synthetic address' } };
  const { controller, calls, account } = createHarness({ existingUser: {
    id: 42, is_verified: 0, metadata: originalMetadata, password: 'existing-test-hash',
  } });
  const res = response();
  await controller.registerWithVerification({ body: { ...credentials, location: validLocation } }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.requiresLogin, true);
  assert.equal(calls.passwordChecks, 1);
  assert.equal(account.metadata.location.addressLine, validLocation.addressLine);
  assert.equal(account.metadata.customSetting, 'keep');
  assert.equal(account.metadata.auth_provider, 'local');
  assert.equal(account.metadata.registration_completed, false);
  assert.ok(calls.execute.every(call => !call.sql.startsWith('INSERT INTO users')));
});

test('retry replaces the complete location subtree, removes obsolete fields and preserves a cleared pin as JSON null', async () => {
  const originalMetadata = {
    custom: { keep: ['value'], nullable: null },
    registration_completed: false,
    location: { schemaVersion: 0, countryCode: 'CL', obsolete: { mustDisappear: true },
      coordinates: { latitude: -33.4, longitude: -70.6, obsoleteAccuracy: 1 },
      levels: [{ code: '13', obsolete: true }], addressLine: 'Old synthetic address' },
  };
  const { controller, calls, account } = createHarness({ existingUser: {
    id: 42, is_verified: 0, metadata: originalMetadata, password: 'existing-test-hash',
  } });
  const input = { ...validLocation, coordinates: null };
  const res = response();
  await controller.registerWithVerification({ body: { ...credentials, location: input } }, res);
  const expected = createLocationCatalogService({ catalog, redisProvider: async () => null }).canonicalizeLocation(input);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(account.metadata.location, expected);
  assert.equal(Object.hasOwn(account.metadata.location, 'coordinates'), true);
  assert.equal(account.metadata.location.coordinates, null);
  assert.equal(Object.hasOwn(account.metadata.location, 'obsolete'), false);
  assert.deepEqual(account.metadata.custom, originalMetadata.custom);
  assert.equal(account.metadata.registration_completed, false);
  assert.equal(calls.execute.filter(call => call.sql.includes("'$.location'")).length, 1);
  // A recursive merge-patch would fail the exact-shape and explicit-null checks.
  const incorrectMerge = mergePatch(originalMetadata, { location: expected });
  assert.equal(Object.hasOwn(incorrectMerge.location, 'coordinates'), false);
  assert.equal(incorrectMerge.location.obsolete.mustDisappear, true);
});

test('password-proven retry adds location to a pre-feature account without changing other metadata', async () => {
  const { controller, account } = createHarness({ existingUser: {
    id: 42, is_verified: 0, metadata: { auth_provider: 'local', custom: { keep: true } }, password: 'existing-test-hash',
  } });
  const res = response();
  await controller.registerWithVerification({ body: { ...credentials, location: validLocation } }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(account.metadata.location.addressLine, validLocation.addressLine);
  assert.equal(typeof account.metadata.location, 'object');
  assert.equal(account.metadata.auth_provider, 'local');
  assert.deepEqual(account.metadata.custom, { keep: true });
});

test('a concurrently verified account is protected by the location UPDATE predicate', async () => {
  const originalMetadata = { location: { addressLine: 'Existing synthetic address' }, custom: 'keep' };
  const { controller, calls, account } = createHarness({
    existingUser: { id: 42, is_verified: 0, metadata: originalMetadata, password: 'existing-test-hash' },
    locationUpdateAffectedRows: 0,
  });
  const res = response();
  await controller.registerWithVerification({ body: { ...credentials, location: validLocation } }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.requiresLogin, true);
  const update = calls.execute.find(call => call.sql.includes("'$.location'"));
  assert.match(update.sql, /WHERE id = \? AND is_verified = 0$/);
  assert.deepEqual(account.metadata.location, originalMetadata.location);
  for (const [key, value] of Object.entries(originalMetadata)) assert.deepEqual(account.metadata[key], value);
});

test('a wrong password on an unverified retry cannot overwrite location and receives the same generic response', async () => {
  const originalMetadata = { location: { addressLine: 'Old synthetic address' } };
  const { controller, calls, account } = createHarness({ existingUser: {
    id: 42, is_verified: 0, metadata: originalMetadata, password: 'existing-test-hash',
  } });
  const res = response();
  await controller.registerWithVerification({ body: { ...credentials, clave: 'different-valid-length-password', location: validLocation } }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.requiresVerification, true);
  assert.equal(calls.passwordChecks, 1);
  assert.deepEqual(account.metadata.location, originalMetadata.location);
  for (const [key, value] of Object.entries(originalMetadata)) assert.deepEqual(account.metadata[key], value);
  assert.ok(calls.execute.every(call => !call.sql.includes("'$.location'")));
  assert.ok(!JSON.stringify(res.body).includes('password'));
});

test('unverified retries without location authenticate before offering login', async () => {
  const { controller, calls, account } = createHarness({ existingUser: {
    id: 42, is_verified: 0, metadata: { custom: 'keep' }, password: 'existing-test-hash',
  } });
  const res = response();
  await controller.registerWithVerification({ body: credentials }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(calls.passwordChecks, 1);
  assert.equal(res.body.requiresLogin, true);
  assert.equal(account.metadata.custom, 'keep');
  assert.equal(account.metadata.location, undefined);
});

test('registered verified accounts receive generic duplicate response without changing location', async () => {
  const { controller, calls } = createHarness({ existingUser: { id: 42, is_verified: 1, metadata: {} } });
  const res = response();
  await controller.registerWithVerification({ body: { ...credentials, location: validLocation } }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.requiresVerification, true);
  assert.equal(calls.emails.length, 0);
  assert.equal(calls.passwordChecks, 0);
});

test('email verification preserves location metadata and never includes the address in the response token fields', async () => {
  const { controller, account, calls } = createHarness();
  await controller.registerWithVerification({ body: { ...credentials, location: validLocation } }, response());
  const before = JSON.stringify(account.metadata.location);
  const res = response();
  await controller.verifyEmail({ body: { email: credentials.correo, code: '123456', newPassword: 'email-proven-final-password' } }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.success, true);
  assert.equal(JSON.stringify(account.metadata.location), before);
  assert.deepEqual(account.metadata.pending_actions, ['accept_terms']);
  assert.ok(account.metadata.email_verified_at);
  assert.ok(!JSON.stringify(res.body).includes(validLocation.addressLine));
  assert.equal(calls.releases, 2);
});

test('registration SQL failures do not expose exact address or coordinates in logs or HTTP errors', async () => {
  const { controller, calls } = createHarness({ failOnSql: sql => sql.startsWith('INSERT INTO users') });
  const res = response();
  await controller.registerWithVerification({ body: { ...credentials, location: validLocation } }, res);
  assert.equal(res.statusCode, 503);
  const visible = JSON.stringify({ logs: calls.errors, body: res.body });
  assert.ok(!visible.includes(validLocation.addressLine));
  assert.ok(!visible.includes(String(validLocation.coordinates.latitude)));
  assert.ok(!visible.includes('SQL failed'));
});

test('verification metadata-write SQL failures do not expose stored location in logs or HTTP errors', async () => {
  const { controller, calls } = createHarness({ failOnSql: sql => sql.startsWith('UPDATE users SET metadata = JSON_MERGE_PATCH') });
  await controller.registerWithVerification({ body: { ...credentials, location: validLocation } }, response());
  const res = response();
  await controller.verifyEmail({ body: { email: credentials.correo, code: '123456', newPassword: 'email-proven-final-password' } }, res);
  assert.equal(res.statusCode, 503);
  const visible = JSON.stringify({ logs: calls.errors, body: res.body });
  assert.ok(!visible.includes(validLocation.addressLine));
  assert.ok(!visible.includes(String(validLocation.coordinates.latitude)));
  assert.ok(!visible.includes('SQL failed'));
});

test('new catalog routes are additive and leave existing registration and catalog routes intact', () => {
  const source = fs.readFileSync(path.join(__dirname, '../routes/auth.routes.js'), 'utf8');
  assert.match(source, /router\.get\('\/locations\/countries', locationController\.countries\)/);
  assert.match(source, /router\.get\('\/locations\/:countryCode\/levels\/:level', locationController\.level\)/);
  assert.match(source, /router\.post\('\/register', authController\.registerWithVerification\)/);
  assert.match(source, /router\.get\('\/paises', authController\.paises\)/);
  assert.match(source, /router\.get\('\/:paisId\/departamentos', authController\.paisIdDepartamentos\)/);
  assert.match(source, /router\.get\('\/:departamentoId\/provincias', authController\.departamentoIdProvincias\)/);
});
