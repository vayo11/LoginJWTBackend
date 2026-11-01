'use strict';

// Real route, JWT middleware and controller; every dependency is synthetic.
// This suite never starts a server or connects to SQL, accounts or AI services.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { loadVerificationServices } = require('./verification-test-loader');

function load(file, modules, logs) {
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), {
    module, exports: module.exports, process: { env: {} },
    console: Object.fromEntries(['log', 'warn', 'error'].map(level => [level, (...args) => logs.push([level, ...args])])),
    require(id) {
      if (!(id in modules)) throw new Error('Unexpected dependency: ' + id);
      return modules[id];
    },
  }, { filename: file });
  return module.exports;
}

function harness({ owner = 101, childExists = true, ownerAccountExists = true, claims = { id: 101, roles: ['parent'] },
  failAt = null, failRollback = false, failRecalculation = false, reassignBeforeLock = false,
  requestReassignmentAfterLock = false, sessionMetadata = {}, sessionAccountExists = true } = {}) {
  const child = { id: 202, user_id: owner, assigned_therapist_id: 303,
    avatar_emoji: 'old', avatar_name: 'old', avatar_category: 'old',
    objetivos: { retained: true }, comunicacion: { retained: true },
    motor: { retained: true }, social: { retained: true }, detalles: { retained: true } };
  const initial = structuredClone(child);
  const calls = { connections: 0, begins: 0, commits: 0, rollbacks: 0, releases: 0, destroys: 0,
    sql: [], external: [], events: [], logs: [] };
  let active = false, locked = false, original;
  const privateError = () => new Error('Synthetic private child data; SQL parameter secret-clinical-fixture');
  const connection = {
    async beginTransaction() {
      calls.begins++; calls.events.push('begin');
      if (failAt === 'begin') throw privateError();
      active = true; original = structuredClone(child);
    },
    async execute(sql, params = []) {
      sql = sql.trim().replace(/\s+/g, ' ');
      calls.sql.push({ sql, params: [...params] });
      calls.events.push(sql);
      assert.equal(active, true, 'Every profile SQL operation must be in the same transaction');
      if (sql === 'SELECT cp.id FROM client_profiles cp INNER JOIN users u ON u.id = cp.user_id WHERE cp.id = ? AND cp.user_id = ? FOR UPDATE') {
        if (failAt === 'ownership') throw privateError();
        if (reassignBeforeLock) child.user_id = 909;
        if (!childExists || !ownerAccountExists || child.id !== params[0] || child.user_id !== params[1]) return [[]];
        locked = true;
        return [[{ id: child.id }]];
      }
      assert.equal(locked, true, 'Sensitive reads and writes require an acquired owner lock');
      assert.equal(child.user_id, 101, 'Ownership must remain current throughout the transaction');
      assert.equal(params.at(-1), child.id);
      if (/as pct/.test(sql)) {
        if (failAt === 'progress') throw privateError();
        return [[{ pct: 75 }]];
      }
      const read = sql.match(/^SELECT (motor|comunicacion|objetivos|social|detalles) FROM client_profiles WHERE id = \?$/);
      if (read) {
        if (failAt === 'read') throw privateError();
        // Model mysql JSON-string results, avoiding accidental shared references.
        return [[{ [read[1]]: JSON.stringify(child[read[1]]) }]];
      }
      if (sql.startsWith('UPDATE client_profiles SET avatar_emoji = ?')) {
        if (failAt === 'write') throw privateError();
        [child.avatar_emoji, child.avatar_name, child.avatar_category] = params;
        return [{ affectedRows: 1 }];
      }
      const write = sql.match(/^UPDATE client_profiles SET (motor|comunicacion|objetivos|social|detalles) = \? WHERE id = \?$/);
      if (write) {
        if (failAt === 'write' || (failAt === 'secondWrite' && calls.sql.filter(c => c.sql.startsWith('UPDATE')).length === 2)) throw privateError();
        child[write[1]] = JSON.parse(params[0]);
        return [{ affectedRows: 1 }];
      }
      throw new Error('Unexpected SQL: ' + sql);
    },
    async commit() {
      calls.commits++; calls.events.push('commit');
      assert.equal(active, true); assert.equal(locked, true);
      if (failAt === 'commit') throw privateError();
      active = false; locked = false;
      if (requestReassignmentAfterLock) child.user_id = 909;
    },
    async rollback() {
      calls.rollbacks++; calls.events.push('rollback');
      if (failRollback) throw privateError();
      Object.assign(child, structuredClone(original)); active = false; locked = false;
    },
    release() { calls.releases++; calls.events.push('release'); },
    destroy() { calls.destroys++; calls.events.push('destroy'); active = false; locked = false; },
  };
  const jwt = { verify(token) {
    if (token !== 'synthetic-local-token') throw new Error('Invalid synthetic JWT');
    return claims;
  } };
  const controller = load('controllers/auth.controller.js', {
    ...loadVerificationServices(),
    '../services/sessionVersion': require('../services/sessionVersion'),
    jsonwebtoken: jwt, bcryptjs: {}, '../config/jwt': {},
    '../config/db': { async getConnection() {
      calls.connections++; if (failAt === 'connection') throw privateError(); return connection;
    } },
    axios: { async post(url, data, options) {
      assert.equal(active, false, 'External AI must not run with an open transaction');
      assert.equal(locked, false, 'External AI must not hold the child row lock');
      assert.ok(calls.events.includes('commit'), 'AI requires a committed authorized save');
      calls.events.push('recalculate'); calls.external.push({ url, data: { ...data }, options: { ...options } });
      if (failRecalculation) throw new Error('Synthetic AI unavailable');
      return { data: { success: true } };
    } },
    '@azure/storage-blob': { BlobServiceClient: { fromConnectionString: () => ({ getContainerClient: () => ({}) }) } },
    sharp() { throw new Error('Unexpected image work'); }, 'google-auth-library': { OAuth2Client: class {} },
    '../services/locationCatalog': {}, '../services/emailService': {}, '../utils/codeGenerator': {},
  }, calls.logs);
  const middleware = load('middlewares/auth.middleware.js', {
    jsonwebtoken: jwt, '../config/jwt': {}, '../services/sessionVersion': require('../services/sessionVersion'),
    '../config/db': { async execute(sql, params) {
      assert.equal(sql, 'SELECT CAST(id AS CHAR) AS id, CAST(metadata AS CHAR) AS metadata FROM users WHERE id = ?');
      assert.equal(typeof params[0], 'string');
      return [sessionAccountExists && ['101','303'].includes(params[0]) ? [{ id:params[0], metadata:JSON.stringify(sessionMetadata) }] : []];
    } }
  }, calls.logs);
  const routes = [];
  const router = { get(...args) { routes.push(['get', ...args]); }, post(...args) { routes.push(['post', ...args]); } };
  load('routes/auth.routes.js', { express: { Router: () => router }, '../controllers/auth.controller': controller,
    '../controllers/location.controller': {}, '../middlewares/auth.middleware': middleware, multer: () => ({}) }, calls.logs);
  const route = routes.find(r => r[0] === 'post' && r[1] === '/profile-section');
  assert.equal(route.length, 4); assert.equal(route[2], middleware.authenticate); assert.equal(route[3], controller.updateProfileSection);
  async function invoke(body = { section: 'objetivos', data: { main_goal: 'Synthetic goal' }, client_id: 202 }, token = 'synthetic-local-token') {
    const req = { headers: token ? { authorization: `Bearer ${token}` } : {}, body };
    const res = { statusCode: 200, status(value) { this.statusCode = value; return this; }, json(value) { this.body = value; return this; } };
    let authenticated = false;
    await route[2](req, res, () => { authenticated = true; });
    if (authenticated) await route[3](req, res);
    return res;
  }
  return { child, initial, calls, invoke };
}

const clinicalData = {
  desarrollo_motor: 'gross', motor_fino: 'fine', desarrollo_lenguaje: 'language',
  desarrollo_social: 'social', comportamientos: ['synthetic'], autonomia: 'autonomy',
  alimentacion: 'food', sueno: 'sleep', eliminacion: 'elimination', medicacion: 'medicine',
};
const cases = [
  ['avatar', { avatar_emoji: 'star', avatar_name: 'Synthetic avatar', avatar_category: 'space' }],
  ['objetivos', { main_goal: 'Synthetic goal', priority_achievement: 'Synthetic achievement' }],
  ['comunicacion', { forma_comunicacion: 'Synthetic communication' }],
  ['entorno', { attends_school: true }],
  ['clinico', clinicalData],
];

for (const [section, data] of cases) {
  test(`${section}: a foreign owner is denied before data reads, writes or AI`, async () => {
    const h = harness({ owner: 909 });
    const res = await h.invoke({ section, data, client_id: 202, user_id: 909, role: 'admin' });
    assert.equal(res.statusCode, 404); assert.equal(res.body.success, false);
    assert.deepEqual(h.child, h.initial); assert.equal(h.calls.sql.length, 1);
    assert.deepEqual(h.calls.sql[0].params, [202, 101]);
    assert.equal(h.calls.rollbacks, 1); assert.equal(h.calls.commits, 0);
    assert.equal(h.calls.releases, 1); assert.equal(h.calls.external.length, 0);
  });
  test(`${section}: the current owner can save with the lock held through all reads/writes`, async () => {
    const h = harness(); const res = await h.invoke({ section, data, client_id: '202' });
    assert.equal(res.statusCode, 200); assert.equal(res.body.success, true);
    assert.equal(h.calls.commits, 1); assert.equal(h.calls.rollbacks, 0); assert.equal(h.calls.releases, 1);
    assert.equal(h.child.user_id, 101); assert.equal(h.child.assigned_therapist_id, 303);
    assert.equal(h.calls.external.length, section === 'avatar' ? 0 : 1);
    if (section === 'avatar') assert.equal(h.child.avatar_name, data.avatar_name);
    else {
      assert.equal(res.body.profile_completion, 90); assert.equal(res.body.recalculo, true);
      assert.deepEqual(h.calls.external[0], {
        url: 'https://api3ia.autismoamigo.com/api/recalcular-terapia',
        data: { client_id: 202, section_updated: section }, options: { timeout: 10000 },
      });
    }
    if (section === 'objetivos') assert.deepEqual(h.child.objetivos, { retained: true, meta_principal: data.main_goal, logro_prioritario: data.priority_achievement });
    if (section === 'comunicacion') assert.deepEqual(h.child.comunicacion, { retained: true, forma_principal: data.forma_comunicacion });
    if (section === 'entorno') assert.deepEqual(h.child.detalles, { retained: true, asiste_escuela: true });
    if (section === 'clinico') {
      assert.deepEqual(h.child.motor, { retained: true, grueso: 'gross', desarrollo: 'gross', fino: 'fine' });
      assert.deepEqual(h.child.comunicacion, { retained: true, desarrollo_lenguaje: 'language' });
      assert.deepEqual(h.child.social, { retained: true, nivel: 'social', desarrollo: 'social' });
      assert.deepEqual(h.child.detalles, { retained: true, comportamientos: ['synthetic'], autonomia: 'autonomy', alimentacion: 'food', sueno: 'sleep', eliminacion: 'elimination', medicacion: 'medicine' });
    }
  });
}

test('missing and foreign children produce the same non-disclosing response', async () => {
  const foreign = harness({ owner: 909 }), missing = harness({ childExists: false });
  const a = await foreign.invoke(), b = await missing.invoke();
  assert.equal(b.statusCode, 404); assert.deepEqual(JSON.parse(JSON.stringify(a.body)), JSON.parse(JSON.stringify(b.body)));
  assert.equal(missing.calls.sql.length, 1); assert.equal(missing.calls.external.length, 0); assert.equal(missing.calls.releases, 1);
});

for (const token of [null, 'invalid-synthetic-token']) {
  test(`missing/invalid authentication (${token}) has no database or AI effect`, async () => {
    const h = harness(); const res = await h.invoke(undefined, token);
    assert.equal(res.statusCode, 401); assert.equal(h.calls.connections, 0); assert.equal(h.calls.external.length, 0);
  });
}

for (const badId of [undefined, null, -1, 0, 1.5, '', ' ', '202x', '-202', '2e2', '0xca', true, [], {}, Number.MAX_SAFE_INTEGER + 1]) {
  test(`invalid child ID ${JSON.stringify(badId)} is rejected before opening SQL`, async () => {
    const h = harness(); const res = await h.invoke({ section: 'avatar', data: {}, client_id: badId });
    assert.equal(res.statusCode, 400); assert.equal(h.calls.connections, 0); assert.equal(h.calls.external.length, 0);
  });
}

for (const badId of [undefined, null, -1, 0, '101x', true, [], {}, Number.MAX_SAFE_INTEGER + 1]) {
  test(`invalid authenticated user ID ${JSON.stringify(badId)} fails closed before SQL`, async () => {
    const h = harness({ claims: { id: badId, user_id: 101, role: 'parent' } });
    const res = await h.invoke();
    assert.equal(res.statusCode, 401); assert.equal(h.calls.connections, 0); assert.equal(h.calls.external.length, 0);
  });
}

test('canonical numeric-string authenticated IDs remain compatible', async () => {
  const h = harness({ claims: { id: '101', roles: ['parent'] } });
  const res = await h.invoke(); assert.equal(res.statusCode, 200); assert.deepEqual(h.calls.sql[0].params, [202, 101]);
});

for (const body of [undefined, null, {}, { section: 'toString', data: {}, client_id: 202 },
  { section: '__proto__', data: {}, client_id: 202 }, { section: 'unknown', data: {}, client_id: 202 },
  ...[undefined, null, [], true, 'text'].map(data => ({ section: 'clinico', data, client_id: 202 }))]) {
  test(`malformed body ${JSON.stringify(body)} has no side effects`, async () => {
    const h = harness(); // null, not default, explicitly tests a missing body.
    const res = await h.invoke(body === undefined ? null : body);
    assert.equal(res.statusCode, 400); assert.equal(h.calls.connections, 0); assert.equal(h.calls.external.length, 0);
  });
}

for (const claims of [
  { id: 303, role: 'therapist', user_type: 'therapist', assigned_therapist_id: 303 },
  { id: 101, role: 'admin', user_type: 'admin' },
  { id: 101, roles: ['superadmin'], user_id: 909 },
  { id: 101, roles: ['parent'], client_id: 202, children: [{ id: 202, user_id: 101 }] },
]) {
  test(`role/assignment/stale-token claims do not grant cross-owner editing: ${JSON.stringify(claims)}`, async () => {
    const h = harness({ owner: 909, claims });
    const res = await h.invoke({ section: 'avatar', data: {}, client_id: 202, id: 909, user_id: 909, role: 'superadmin' });
    assert.equal(res.statusCode, 404); assert.equal(h.calls.sql.length, 1); assert.equal(h.calls.external.length, 0);
    assert.deepEqual(h.child, h.initial);
  });
}

test('ownership revoked before the locking query is denied using current DB relationship', async () => {
  const h = harness({ reassignBeforeLock: true });
  const res = await h.invoke(); assert.equal(res.statusCode, 404);
  assert.equal(h.calls.sql.length, 1); assert.equal(h.calls.external.length, 0);
});

test('transaction lock protects reads and writes; a later request rechecks the new owner', async () => {
  const h = harness({ requestReassignmentAfterLock: true });
  const first = await h.invoke(); assert.equal(first.statusCode, 200); assert.equal(h.child.user_id, 909);
  const writes = h.calls.sql.filter(c => c.sql.startsWith('UPDATE')).length;
  const second = await h.invoke(); assert.equal(second.statusCode, 404);
  assert.equal(h.calls.sql.filter(c => c.sql.startsWith('UPDATE')).length, writes);
  assert.equal(h.calls.external.length, 1);
});

for (const failAt of ['connection', 'begin', 'ownership', 'read', 'write', 'secondWrite', 'progress', 'commit']) {
  test(`${failAt} failure rolls back/release safely and never invokes recalculation`, async () => {
    const h = harness({ failAt });
    const res = await h.invoke({ section: 'clinico', data: clinicalData, client_id: 202 });
    assert.equal(res.statusCode, 500); assert.equal(res.body.success, false);
    assert.deepEqual(h.child, h.initial); assert.equal(h.calls.external.length, 0);
    assert.equal(h.calls.releases, failAt === 'connection' ? 0 : 1);
    assert.equal(h.calls.rollbacks, failAt === 'connection' ? 0 : 1);
    assert.doesNotMatch(JSON.stringify([res.body, h.calls.logs]), /secret-clinical-fixture|Synthetic private child data/);
  });
}

test('rollback failure is contained, sanitized and destroys its uncertain pooled connection', async () => {
  const h = harness({ failAt: 'write', failRollback: true }); const res = await h.invoke();
  assert.equal(res.statusCode, 500); assert.equal(h.calls.releases, 0); assert.equal(h.calls.destroys, 1); assert.equal(h.calls.external.length, 0);
  assert.doesNotMatch(JSON.stringify([res.body, h.calls.logs]), /secret-clinical-fixture|Synthetic private child data/);
});

test('AI failure after commit preserves the authorized save and legacy success contract', async () => {
  const h = harness({ failRecalculation: true }); const res = await h.invoke();
  assert.equal(res.statusCode, 200); assert.equal(res.body.success, true); assert.equal(res.body.recalculo, false);
  assert.equal(h.child.objetivos.meta_principal, 'Synthetic goal');
  assert.equal(h.calls.commits, 1); assert.equal(h.calls.rollbacks, 0); assert.equal(h.calls.releases, 1);
});

for (const fixture of [{ ownerAccountExists: false }, { owner: null }, { childExists: false }]) {
  test(`deleted/missing owner or child relationship fails closed: ${JSON.stringify(fixture)}`, async () => {
    const h = harness(fixture); const res = await h.invoke();
    assert.equal(res.statusCode, 404); assert.equal(h.calls.sql.length, 1);
    assert.deepEqual(h.child, h.initial); assert.equal(h.calls.external.length, 0);
    assert.equal(h.calls.commits, 0); assert.equal(h.calls.rollbacks, 1); assert.equal(h.calls.releases, 1);
  });
}

for (const fixture of [{ failAt: 'begin', failRollback: true }, { owner: 909, failRollback: true }]) {
  test(`failed cleanup after BEGIN or access denial discards the connection: ${JSON.stringify(fixture)}`, async () => {
    const h = harness(fixture); const res = await h.invoke();
    assert.equal(res.statusCode, 500); assert.equal(h.calls.releases, 0); assert.equal(h.calls.destroys, 1);
    assert.equal(h.calls.external.length, 0); assert.equal(h.calls.commits, 0);
    assert.deepEqual(h.child, h.initial);
    assert.doesNotMatch(JSON.stringify([res.body, h.calls.logs]), /secret-clinical-fixture|Synthetic private child data/);
  });
}

test('profile route rejects revoked, malformed and missing sessions before clinical SQL', async()=>{
 for(const options of [{claims:{id:101,sv:0},sessionMetadata:{auth_session_version:1}}, {claims:{id:101,sv:'1'}}, {sessionMetadata:{auth_session_version:'1'}}, {sessionAccountExists:false}]) {
  const h=harness(options);const res=await h.invoke();assert.equal(res.statusCode,401);assert.equal(h.calls.connections,0);assert.equal(h.calls.external.length,0);
 }
});
test('profile route accepts matching nonzero session version using real sessionVersion checks',async()=>{
 const h=harness({claims:{id:101,sv:3,roles:['parent']},sessionMetadata:{auth_session_version:3}});
 assert.equal((await h.invoke()).statusCode,200);assert.equal(h.calls.commits,1);
});
