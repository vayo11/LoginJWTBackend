'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { loadVerificationServices } = require('./verification-test-loader');
const { createLocationCatalogService, LocationError } = require('../services/locationCatalog');
const { catalog, validLocation } = require('./location.fixture');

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

// Isolated model of the existing SQL transaction. No real resources or secrets.
function createHarness({ metadata = {}, parentExists = true, parentType = 'parent',
  existingClientId = null, storedString = false, failOnSql = () => false,
  failConnection = false, failRollback = false, failDestroy = false, withTherapist = false,
  existingTherapistId = withTherapist ? 72 : null, therapistCapacity = 20, therapistCount = 0,
  subscription = { id: 91, plan_code: 'IA', estado: 'activa', fecha_inicio: '2026-10-01', fecha_fin: '2027-12-31', billing_cycle: 'anual', cancel_at_period_end: 1 } } = {}) {
  const account = { id: 42, name: 'Synthetic parent', metadata: structuredClone(metadata) };
  const calls = { connections: 0, begin: 0, execute: [], releases: 0, destroys: 0, commits: 0, rollbacks: 0, logs: [], ai: [], tokens: [] };
  let original;
  const execute = async (sql, params = []) => {
    calls.execute.push({ sql, params });
    if (failOnSql(sql)) {
      const error = new Error(`Private database error: ${validLocation.addressLine} ${JSON.stringify(params)}`);
      error.sqlMessage = error.message;
      error.sql = sql;
      throw error;
    }
    if (sql.startsWith('SELECT JSON_EXTRACT')) {
      assert.equal(params[0], 42);
      assert.match(sql, /WHERE id = \? AND user_type = 'parent'$/);
      if (!parentExists || parentType !== 'parent') return [[]];
      return [[{ location: storedString ? JSON.stringify(account.metadata.location ?? null) : account.metadata.location ?? null }]];
    }
    if (sql.startsWith('SELECT id FROM users')) {
      assert.equal(params[0], 42);
      assert.match(sql, /WHERE id = \? AND user_type = 'parent' FOR UPDATE$/);
      return [parentExists && parentType === 'parent' ? [{ id: 42 }] : []];
    }
    if (sql.startsWith('UPDATE users SET name')) {
      account.name = params[0];
      account.metadata = mergePatch(account.metadata, JSON.parse(params[1]));
      if (sql.includes('JSON_SET')) {
        assert.match(sql, /JSON_SET\(JSON_MERGE_PATCH\(COALESCE\(metadata, '\{\}'\), \?\), '\$\.location', JSON_EXTRACT\(\?, '\$'\)\)/);
        assert.match(sql, /WHERE id = \? AND user_type = 'parent'$/);
        assert.equal(params[3], 42);
        account.metadata.location = JSON.parse(params[2]);
      } else assert.equal(params[2], 42);
      return [{ affectedRows: 1 }];
    }
    if (sql.startsWith('SELECT id,metadata FROM users')) return [[{id:72,metadata:{max_patients:therapistCapacity}}]];
    if (sql.startsWith('SELECT id FROM client_profiles WHERE assigned_therapist_id')) return [Array.from({length:therapistCount},(_,i)=>({id:100+i}))];
    if (sql.startsWith('SELECT id FROM client_profiles')) {
      assert.deepEqual([...params], [42]);
      return [existingClientId === null ? [] : [{ id: existingClientId }]];
    }
    if (/INSERT INTO client_profiles/.test(sql)) return [{ insertId: 71 }];
    if (sql.startsWith('SELECT id FROM subscription_plans')) return [[{ id: 3 }]];
    if (sql.startsWith('SELECT s.*, sp.code AS plan_code')) return [subscription ? [{...subscription}] : []];
    if (sql.startsWith('SELECT assigned_therapist_id')) return [[{ assigned_therapist_id: existingTherapistId }]];
    if (/SELECT u.id as therapist_id/.test(sql)) return [withTherapist ? [{ therapist_id: 72, name: 'Synthetic therapist', metadata: { specialty: 'Synthetic specialty' } }] : []];
    if (sql.startsWith('UPDATE users SET metadata = JSON_MERGE_PATCH')) {
      assert.equal(params[1], 42);
      account.metadata = mergePatch(account.metadata, JSON.parse(params[0]));
    }
    return [{ affectedRows: 1 }];
  };
  const connection = {
    execute,
    beginTransaction: async () => { calls.begin++; original = structuredClone(account); },
    rollback: async () => { calls.rollbacks++; if (failRollback) throw new Error(validLocation.addressLine); Object.assign(account, original); },
    commit: async () => { calls.commits++; },
    release: () => { calls.releases++; },
    destroy: () => { calls.destroys++; if (failDestroy) throw new Error(validLocation.addressLine); },
  };
  const locationService = createLocationCatalogService({ catalog, redisProvider: async () => null });
  const modules = {
    ...loadVerificationServices(),
    '../services/sessionVersion': require('../services/sessionVersion'),
    jsonwebtoken: { sign: payload => { calls.tokens.push(payload); return 'synthetic-token'; } }, bcryptjs: {},
    '../config/db': { execute, getConnection: async () => { calls.connections++; if (failConnection) throw new Error(validLocation.addressLine); return connection; } },
    '../config/jwt': {},
    axios: { post: async (...args) => { calls.ai.push(args); return { data: { terapia: { id: 1 }, actividades: [] } }; } },
    '@azure/storage-blob': { BlobServiceClient: { fromConnectionString: () => ({ getContainerClient: () => ({}) }) } },
    sharp: () => { throw new Error('Unexpected image operation'); },
    'google-auth-library': { OAuth2Client: class {} },
    '../services/emailService': {}, '../utils/codeGenerator': {},
    '../services/locationCatalog': { getLocationCatalog: () => locationService, LocationError },
  };
  const module = { exports: {} };
  const context = vm.createContext({ module, exports: module.exports, process: { env: {} }, Date, JSON, Object, Array,
    console: { log(...args) { calls.logs.push(args); }, warn(...args) { calls.logs.push(args); }, error(...args) { calls.logs.push(args); } },
    require(name) { if (!(name in modules)) throw new Error(`Unexpected module: ${name}`); return modules[name]; },
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../controllers/auth.controller.js'), 'utf8'), context);
  return { controller: module.exports, calls, account, expected: locationService.canonicalizeLocation };
}

const user = { id: 42, email: 'synthetic-parent@example.test' };
const profile = {
  nombre: 'Synthetic', apellidoPaterno: 'Parent', telefono: '000000000', parentesco: 'Madre',
  nombrePaciente: 'Synthetic child', fechaNacimiento: '2021-01-01', edad: 60, sexo: 'otro',
  diagnosticoPrincipal: 'Synthetic condition', diagnosticoSecundario: null,
  nivelCondicion: 1, sesionesPorSemana: 2,
};
function response() {
  return { statusCode: 200, headers: {}, status(value) { this.statusCode = value; return this; },
    set(name, value) { this.headers[name] = value; return this; }, json(value) { this.body = value; return this; } };
}
async function save(harness, location = validLocation, additions = {}) {
  const res = response();
  await harness.controller.createQuickProfile({ user, body: { ...profile, location, ...additions } }, res);
  return res;
}

for (const [countryCode, codes] of [['PE', ['15', '1501', '150101']], ['CO', ['11', '11001']], ['CL', ['13', '131', '13101']]]) {
  test(`onboarding saves canonical ${countryCode} location in the existing parent transaction`, async () => {
    const h = createHarness({ metadata: { auth_provider: 'google', custom: { keep: true } } });
    const input = { ...validLocation, countryCode, levels: codes.map(code => ({ code, name: 'Untrusted name' })), unknown: 'drop' };
    const res = await save(h, input);
    assert.equal(res.statusCode, 200);
    assert.deepEqual(h.account.metadata.location, h.expected(input));
    assert.equal(h.account.metadata.auth_provider, 'google');
    assert.deepEqual(h.account.metadata.custom, { keep: true });
    assert.equal(h.account.metadata.registration_completed, true);
    assert.equal(h.calls.begin, 1); assert.equal(h.calls.commits, 1); assert.equal(h.calls.releases, 1);
    assert.equal(h.calls.rollbacks, 0);
    assert.equal(h.calls.execute.filter(call => call.sql.startsWith('UPDATE users SET name')).length, 1);
    assert.ok(!JSON.stringify(h.calls.tokens).includes(input.addressLine));
    assert.ok(!JSON.stringify(h.calls.ai).includes(input.addressLine));
    assert.ok(!JSON.stringify(res.body).includes(input.addressLine));
  });
}

test('replacement removes obsolete nested location fields and clearing a pin preserves JSON null', async () => {
  const h = createHarness({ metadata: { auth_provider: 'local', location: { ...validLocation, obsolete: { old: true } }, custom: ['keep'] } });
  const input = { ...validLocation, coordinates: null };
  const res = await save(h, input);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(h.account.metadata.location, h.expected(input));
  assert.equal(Object.hasOwn(h.account.metadata.location, 'coordinates'), true);
  assert.equal(h.account.metadata.location.coordinates, null);
  assert.equal(Object.hasOwn(h.account.metadata.location, 'obsolete'), false);
  assert.deepEqual(h.account.metadata.custom, ['keep']);
});

test('legacy omission preserves an existing location and does not introduce a location role check', async () => {
  const h = createHarness({ metadata: { location: validLocation, custom: 'keep' } });
  const res = response();
  await h.controller.createQuickProfile({ user, body: profile }, res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(h.account.metadata.location, validLocation);
  assert.ok(h.calls.execute.every(call => !call.sql.includes('JSON_SET') && !call.sql.includes('SELECT id FROM users')));
});

test('legacy profile creation without location still succeeds without inventing a location', async () => {
  const h = createHarness(); const res = response();
  await h.controller.createQuickProfile({ user, body: profile }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(h.account.metadata.location, undefined);
});

for (const [label, location] of [
  ['null object', null], ['string object', 'invalid'], ['array object', []],
  ['unsupported country', { ...validLocation, countryCode: 'US' }],
  ['cross-country hierarchy', { ...validLocation, countryCode: 'CL' }],
  ['missing level', { ...validLocation, levels: [{ code: '15' }] }],
  ['mixed ancestors', { ...validLocation, levels: [{ code: '08' }, { code: '1501' }, { code: '150101' }] }],
  ['unknown code', { ...validLocation, levels: [{ code: '15' }, { code: '1501' }, { code: '999999' }] }],
  ['short address', { ...validLocation, addressLine: '   ' }],
  ['control character', { ...validLocation, addressLine: 'Private\naddress' }],
  ['out-of-range latitude', { ...validLocation, coordinates: { latitude: 91, longitude: 0 } }],
  ['numeric-string coordinates', { ...validLocation, coordinates: { latitude: '-12', longitude: -77 } }],
]) {
  test(`invalid ${label} is rejected before any database activity`, async () => {
    const h = createHarness(); const res = await save(h, location);
    assert.equal(res.statusCode, 400);
    assert.equal(h.calls.connections, 0); assert.equal(h.calls.execute.length, 0);
    assert.equal(h.calls.ai.length, 0); assert.equal(h.calls.commits, 0);
    assert.ok(res.body.field.startsWith('location'));
  });
}

test('omitted coordinates are canonical null rather than an inferred map-center location', async () => {
  const h = createHarness(); const { coordinates, ...input } = validLocation;
  const res = await save(h, input);
  assert.equal(res.statusCode, 200); assert.equal(h.account.metadata.location.coordinates, null);
});

test('request-supplied user/client identifiers cannot redirect parent or child ownership', async () => {
  const h = createHarness({ existingClientId: 71 });
  const res = await save(h, validLocation, { user_id: 999, userId: 999, id: 999, client_id: 888, clientId: 888, metadata: { location: { addressLine: 'attacker' } } });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(h.account.metadata.location, h.expected(validLocation));
  const update = h.calls.execute.find(call => /UPDATE client_profiles\s+SET nombre_nino/.test(call.sql));
  assert.equal(update.params.at(-1), 71);
  assert.ok(h.calls.execute.every(call => !call.params.includes(999) && !call.params.includes(888)));
});

for (const [label, options] of [['non-parent', { parentType: 'therapist' }], ['missing parent', { parentExists: false }]]) {
  test(`${label} cannot save or retrieve parent location, even with a claimed parent JWT role`, async () => {
    const h = createHarness(options); const res = response();
    await h.controller.createQuickProfile({ user: { ...user, role: 'parent', roles: ['parent'] }, body: { ...profile, location: validLocation } }, res);
    assert.equal(res.statusCode, 403); assert.equal(h.calls.rollbacks, 1); assert.equal(h.calls.commits, 0);
    assert.ok(h.calls.execute.every(call => !/^\s*(?:UPDATE|INSERT)/.test(call.sql)));
    const read = response(); await h.controller.getProfileLocation({ user }, read);
    assert.equal(read.statusCode, 403); assert.equal(read.body.location, undefined);
  });
}

test('supported temporary JWT with only id/email and no role claim can save parent location', async () => {
  const h = createHarness(); const res = await save(h);
  assert.equal(res.statusCode, 200);
});

test('existing therapist assignment and saved location survive onboarding without reassigning', async () => {
  const h = createHarness({ withTherapist: true, metadata: { custom: { keep: true }, assigned_therapist_id: 72 } });
  const res = await save(h);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(h.account.metadata.location, h.expected(validLocation));
  assert.deepEqual(h.account.metadata.custom, { keep: true });
  assert.equal(h.account.metadata.assigned_therapist_id, 72);
});

for (const [label, failOnSql] of [['parent write', sql => sql.startsWith('UPDATE users SET name')], ['child write', sql => /INSERT INTO client_profiles/.test(sql)]]) {
  test(`failure during ${label} rolls back the transaction and does not leak the address`, async () => {
    const original = { location: { ...validLocation, addressLine: 'Old synthetic address' }, custom: 'keep' };
    const h = createHarness({ metadata: original, failOnSql }); const res = await save(h);
    assert.equal(res.statusCode, 500); assert.equal(h.calls.rollbacks, 1); assert.equal(h.calls.commits, 0); assert.equal(h.calls.releases, 1);
    assert.deepEqual(h.account.metadata, original);
    const visible = JSON.stringify({ logs: h.calls.logs, body: res.body });
    assert.ok(!visible.includes(validLocation.addressLine)); assert.ok(!visible.includes('Private database error'));
    assert.equal(h.calls.ai.length, 0);
  });
}

test('failed connection and rollback errors return safe failures without private details', async () => {
  for (const options of [{ failConnection: true }, { failRollback: true, failOnSql: sql => sql.startsWith('UPDATE users SET name') }, { failRollback: true, failDestroy: true, failOnSql: sql => sql.startsWith('UPDATE users SET name') }]) {
    const h = createHarness(options); const res = await save(h);
    assert.equal(res.statusCode, 500);
    assert.ok(!JSON.stringify({ body: res.body, logs: h.calls.logs }).includes(validLocation.addressLine));
    assert.equal(h.calls.releases, 0);
    assert.equal(h.calls.destroys, options.failRollback ? 1 : 0);
  }
});

for (const storedString of [false, true]) {
  test(`GET retrieves only canonical authenticated-parent location from ${storedString ? 'string' : 'object'} metadata`, async () => {
    const h = createHarness({ storedString, metadata: { location: { ...validLocation, countryName: 'Fake', levels: validLocation.levels.map(level => ({ ...level, name: 'Fake' })), secret: 'drop' }, privateOtherData: 'must-not-leak' } });
    const res = response();
    await h.controller.getProfileLocation({ user, query: { user_id: 999, client_id: 888 }, params: { id: 999 }, body: { id: 999 } }, res);
    assert.equal(res.statusCode, 200); assert.deepEqual(res.body.location, h.expected(validLocation));
    assert.equal(res.headers['Cache-Control'], 'private, no-store');
    assert.deepEqual(Object.keys(res.body), ['success', 'location']);
    assert.ok(!JSON.stringify(res.body).includes('must-not-leak'));
    assert.ok(!JSON.stringify(res.body).includes('Fake'));
    assert.equal(h.calls.connections, 0); assert.equal(h.calls.execute.length, 1);
  });
}

test('read after save returns the exact replacement with null pin and remains read-only', async () => {
  const h = createHarness(); await save(h, { ...validLocation, coordinates: null });
  const res = response(); await h.controller.getProfileLocation({ user }, res);
  assert.deepEqual(res.body.location, h.account.metadata.location);
  assert.equal(h.calls.commits, 1);
});

test('missing location returns null without writing or revealing other metadata', async () => {
  const h = createHarness({ metadata: { custom: 'keep' } }); const res = response();
  await h.controller.getProfileLocation({ user }, res);
  assert.equal(res.statusCode, 200); assert.equal(res.body.location, null);
  assert.deepEqual(h.account.metadata, { custom: 'keep' });
});

test('invalid saved location returns a recoverable safe conflict and never logs its contents', async () => {
  const h = createHarness({ metadata: { location: { countryCode: 'INVALID', addressLine: validLocation.addressLine } } });
  const res = response(); await h.controller.getProfileLocation({ user }, res);
  assert.equal(res.statusCode, 409); assert.equal(res.body.code, 'SAVED_LOCATION_INVALID');
  assert.ok(!JSON.stringify({ body: res.body, logs: h.calls.logs }).includes(validLocation.addressLine));
  assert.equal(h.calls.execute.length, 1);
});

test('GET database failure never includes SQL/private data in response or logs', async () => {
  const h = createHarness({ failOnSql: () => true }); const res = response();
  await h.controller.getProfileLocation({ user }, res);
  assert.equal(res.statusCode, 500);
  assert.ok(!JSON.stringify({ body: res.body, logs: h.calls.logs }).includes(validLocation.addressLine));
  assert.equal(res.headers['Cache-Control'], 'private, no-store');
});

test('missing or malformed authenticated identity is rejected before reading or writing', async () => {
  for (const id of [undefined, null, true, {}, [42], 0, -1, 1.5, '42 OR 1=1', ' 42 ', '999999999999999999999']) {
    const h = createHarness();
    for (const method of ['getProfileLocation', 'createQuickProfile']) {
      const res = response(); await h.controller[method]({ user: { id }, body: { ...profile, location: validLocation } }, res);
      assert.equal(res.statusCode, 401); assert.equal(h.calls.connections, 0); assert.equal(h.calls.execute.length, 0);
    }
  }
});

test('new read and existing save are guarded by the identical authentication middleware', () => {
  const source = fs.readFileSync(path.join(__dirname, '../routes/auth.routes.js'), 'utf8');
  assert.match(source, /router\.get\('\/profile-location', authenticate, authController\.getProfileLocation\)/);
  assert.match(source, /router\.post\('\/quick-profile', authenticate, authController\.createQuickProfile\)/);
});

 test('onboarding preserves existing plan, later expiry and cancellation; response and JWT agree', async () => {
  const h = createHarness(); const res = await save(h);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.subscription.plan, 'IA');
  assert.equal(res.body.subscription.end_date, '2027-12-31T00:00:00.000Z');
  assert.equal(h.calls.tokens[0].subscription_end, res.body.subscription.end_date);
  assert.equal(h.calls.tokens[0].plan, 'IA');
  assert.equal(h.calls.execute.filter(c => /UPDATE subscriptions|INSERT INTO subscriptions/.test(c.sql)).length, 0);
});

for (const [label, state, plan, end, shouldAssign] of [
 ['valid trial', 'trial', 'Trial', '2099-01-01', true],
 ['valid therapist', 'activa', 'Therapist', '2099-01-01', true],
 ['valid lowercase therapist', 'active', 'therapist', '2099-01-01', true],
 ['IA only', 'activa', 'IA', '2099-01-01', false],
 ['expired therapist', 'activa', 'Therapist', '2000-01-01', false],
 ['cancelled therapist', 'cancelada', 'Therapist', '2099-01-01', false]
]) test(`onboarding missing assignment honors ${label} entitlement without rewriting subscription`, async()=>{
 const h=createHarness({withTherapist:true,existingTherapistId:null,subscription:{id:91,estado:state,plan_code:plan,fecha_inicio:'2026-10-01',fecha_fin:end,billing_cycle:'mensual',cancel_at_period_end:1}});
 const res=await save(h);assert.equal(res.statusCode,200);
 assert.equal(h.calls.execute.some(c=>c.sql.startsWith('UPDATE client_profiles SET assigned_therapist_id')),shouldAssign);
 assert.equal(h.calls.execute.some(c=>/UPDATE subscriptions|INSERT INTO subscriptions/.test(c.sql)),false);
 if(shouldAssign){assert.equal(res.body.token,'synthetic-token');assert.equal(h.calls.tokens[0].assigned_therapist_id,72);assert.ok(h.calls.execute.some(c=>c.sql.includes("status='active' FOR UPDATE")));}
});
for(const [capacity,count] of [[0,0],[1,1]])test(`onboarding cannot exceed locked capacity ${capacity}/${count}`,async()=>{
 const h=createHarness({withTherapist:true,existingTherapistId:null,therapistCapacity:capacity,therapistCount:count,subscription:{id:91,estado:'activa',plan_code:'Therapist',fecha_inicio:'2026-10-01',fecha_fin:'2099-01-01',billing_cycle:'mensual'}});
 const res=await save(h);assert.equal(res.statusCode,200);
 assert.equal(h.calls.execute.some(c=>c.sql.startsWith('UPDATE client_profiles SET assigned_therapist_id')),false);
});
test('onboarding preserves nonnull assignment even with other therapists available',async()=>{
 const h=createHarness({withTherapist:true,existingTherapistId:88,metadata:{assigned_therapist_id:88},subscription:{id:91,estado:'activa',plan_code:'Therapist',fecha_inicio:'2026-10-01',fecha_fin:'2099-01-01',billing_cycle:'mensual'}});
 const res=await save(h);assert.equal(res.statusCode,200);assert.equal(h.calls.tokens[0].assigned_therapist_id,88);
 assert.equal(h.calls.execute.some(c=>c.sql.startsWith('UPDATE client_profiles SET assigned_therapist_id')),false);
 assert.equal(h.calls.execute.some(c=>c.sql.startsWith('SELECT id,metadata FROM users')),false);
});
