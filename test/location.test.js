'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createLocationCatalogService, createRedisProvider, LocationError } = require('../services/locationCatalog');
const { createLocationController } = require('../controllers/location.controller');
const { catalog, validLocation } = require('./location.fixture');

function service(redisProvider = async () => null) {
  return createLocationCatalogService({ catalog, redisProvider, memoryTtlMs: 0 });
}
function response() {
  return { statusCode: 200, headers: {}, status(value) { this.statusCode = value; return this; },
    set(key, value) { this.headers[key] = value; return this; }, json(value) { this.body = value; return this; } };
}

test('countries expose the correct number and labels of administrative levels', async () => {
  const result = await service().listCountries();
  assert.equal(result.source, 'catalog');
  assert.deepEqual(result.data.map(c => [c.code, c.levels.map(l => l.label)]), [
    ['PE', ['Departamento', 'Provincia', 'Distrito']],
    ['CO', ['Departamento', 'Municipio']],
    ['CL', ['Región', 'Provincia', 'Comuna']],
  ]);
  assert.ok(result.data.every(c => !Object.hasOwn(c, 'nodes')));
});

test('level queries respect country and parent ancestry and preserve leading zeros', async () => {
  const result = await service().listLevel('PE', '2', '08');
  assert.deepEqual(result.data.map(n => n.code), ['0801']);
  await assert.rejects(service().listLevel('CL', 2, '15'), LocationError);
  await assert.rejects(service().listLevel('PE', 2, '08:bad'), LocationError);
  await assert.rejects(service().listLevel('CO', 3, '11001'), LocationError);
  await assert.rejects(service().listLevel('PE', '1.0'), LocationError);
  await assert.rejects(service().listLevel('PE', 1, '15'), LocationError);
  await assert.rejects(service().listLevel('US', 1), LocationError);
  await assert.rejects(service().listLevel('PE', 2, ['15']), LocationError);
});

test('Redis caches only immutable public catalog data in a versioned namespace', async () => {
  const values = new Map();
  const writes = [];
  const client = { get: async key => values.get(key), set: async (key, value, options) => {
    writes.push({ key, value, options }); values.set(key, value);
  } };
  const api = service(async () => client);
  assert.equal((await api.listCountries()).source, 'catalog');
  assert.equal((await api.listCountries()).source, 'redis');
  assert.equal(writes.length, 1);
  assert.match(writes[0].key, /^autismoamigo:locations:v1:[a-f0-9]{16}:countries$/);
  assert.equal(writes[0].options.EX, 86400);
  assert.ok(!writes[0].value.includes('addressLine'));
  assert.ok(!writes[0].value.includes('coordinates'));
});

test('missing, corrupted and failing Redis all fall back to the trusted snapshot', async () => {
  for (const redisProvider of [async () => null, async () => { throw new Error('unavailable'); },
    async () => ({ get: async () => '{broken', set: async () => { throw new Error('offline'); } }),
    async () => ({ get: async () => JSON.stringify({ data: ['fake'] }), set: async () => {} })]) {
    const result = await service(redisProvider).listLevel('PE', 2, '15');
    assert.equal(result.source, 'catalog');
    assert.equal(result.data[0].code, '1501');
  }
});

test('concurrent catalog reads coalesce and immutable responses are briefly memoized', async () => {
  let reads = 0;
  let clock = 0;
  let release;
  const values = new Map();
  const client = { get: async key => { reads++; await new Promise(resolve => { release = resolve; }); return values.get(key); },
    set: async (key, value) => { values.set(key, value); } };
  const api = createLocationCatalogService({ catalog, redisProvider: async () => client, now: () => clock, memoryTtlMs: 30 });
  const requests = Array.from({ length: 20 }, () => api.listCountries());
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(reads, 1);
  release();
  const results = await Promise.all(requests);
  assert.ok(results.every(result => result.data.length === 3));
  await api.listCountries();
  assert.equal(reads, 1);
  clock = 31;
  const refreshed = api.listCountries();
  await new Promise(resolve => setImmediate(resolve));
  release();
  assert.equal((await refreshed).source, 'redis');
  assert.equal(reads, 2);
});

test('Redis timeouts open a shared cooldown instead of adding more pending commands', async () => {
  let reads = 0;
  let clock = 0;
  const client = { get: async () => { reads++; return new Promise(() => {}); }, set: async () => {} };
  const api = createLocationCatalogService({ catalog, redisProvider: async () => client,
    now: () => clock, memoryTtlMs: 0, cacheRetryAfterMs: 60, cacheTimeoutMs: 5 });
  assert.equal((await api.listCountries()).source, 'catalog');
  assert.equal(reads, 1);
  await api.listCountries();
  await api.listLevel('PE', 1);
  assert.equal(reads, 1);
  clock = 61;
  assert.equal((await api.listCountries()).source, 'catalog');
  assert.equal(reads, 2);
});

test('absent REDIS_URL never creates a Redis connection', async () => {
  let connections = 0;
  const client = { options: {}, connect: async () => { connections++; } };
  assert.equal(await createRedisProvider({ clientProvider: () => client })(), null);
  assert.equal(connections, 0);
});

test('the existing Redis client is reused without reconfiguration or disconnection', async () => {
  let connections = 0;
  let disconnects = 0;
  const client = { options: { url: 'redis://example.test:6379' }, isReady: false, isOpen: false,
    connect: async () => { connections++; client.isOpen = true; client.isReady = true; },
    disconnect: () => { disconnects++; }, destroy: () => { disconnects++; } };
  const provider = createRedisProvider({ clientProvider: () => client });
  assert.equal(await provider(), client);
  assert.equal(await provider(), client);
  assert.equal(connections, 1);
  assert.equal(disconnects, 0);
  assert.equal(client.options.url, 'redis://example.test:6379');
});

test('a connection opened by another existing consumer is not reopened', async () => {
  let connections = 0;
  const client = { options: { url: 'redis://example.test:6379' }, isReady: false, isOpen: true,
    connect: async () => { connections++; } };
  assert.equal(await createRedisProvider({ clientProvider: () => client })(), null);
  assert.equal(connections, 0);
});

test('canonical metadata is derived from trusted geography and contains no unrecognized fields', () => {
  const result = service().canonicalizeLocation({ ...validLocation, countryName: 'tampered', arbitrary: 'discard',
    levels: validLocation.levels.map(level => ({ ...level, name: 'tampered' })) });
  assert.equal(result.countryName, 'Perú');
  assert.equal(result.levels[2].name, 'Lima');
  assert.equal(result.levels[2].key, 'district');
  assert.equal(result.schemaVersion, 1);
  assert.equal(result.catalogVersion, catalog.version);
  assert.equal(result.arbitrary, undefined);
});

test('Colombia requires two levels and Chile requires three', () => {
  const api = service();
  assert.equal(api.canonicalizeLocation({ ...validLocation, countryCode: 'CO', levels: [{ code: '11' }, { code: '11001' }] }).levels.length, 2);
  assert.equal(api.canonicalizeLocation({ ...validLocation, countryCode: 'CL', levels: [{ code: '13' }, { code: '131' }, { code: '13101' }] }).levels.length, 3);
  assert.throws(() => api.canonicalizeLocation({ ...validLocation, countryCode: 'CO' }), LocationError);
});

test('country changes and tampered level chains are rejected server-side', () => {
  for (const change of [
    { countryCode: 'CL' }, { countryCode: 'US' }, { countryCode: null },
    { levels: [{ code: '08' }, { code: '1501' }, { code: '150101' }] },
    { levels: [{ code: '15' }, { code: '1501' }, { code: '080101' }] },
    { levels: [{ code: 15 }, { code: '1501' }, { code: '150101' }] },
    { levels: [{ code: '15' }, { code: '1501' }] }, { levels: 'bad' },
  ]) assert.throws(() => service().canonicalizeLocation({ ...validLocation, ...change }), LocationError);
});

test('exact address validates length and control characters and normalizes whitespace', () => {
  assert.equal(service().canonicalizeLocation({ ...validLocation, addressLine: '  Calle  de prueba 123  ' }).addressLine, 'Calle de prueba 123');
  for (const addressLine of ['', '1234', 'a'.repeat(241), 'Calle\u0000 123', 'Calle\n123', 'Calle\u0085 123', 'Calle\u009b 123', null, 123]) {
    assert.throws(() => service().canonicalizeLocation({ ...validLocation, addressLine }), LocationError);
  }
});

test('map is optional and valid coordinates are stored with six-decimal precision', () => {
  const withoutPin = { ...validLocation }; delete withoutPin.coordinates;
  assert.equal(service().canonicalizeLocation(withoutPin).coordinates, null);
  assert.deepEqual(service().canonicalizeLocation({ ...validLocation, coordinates: { latitude: -12.12345678, longitude: -77.12345678 } }).coordinates,
    { latitude: -12.123457, longitude: -77.123457 });
});

test('coordinates must be a finite numeric pair inside geographic bounds', () => {
  for (const coordinates of [{ latitude: 91, longitude: 0 }, { latitude: -91, longitude: 0 },
    { latitude: 0, longitude: 181 }, { latitude: 0, longitude: -181 },
    { latitude: NaN, longitude: 1 }, { latitude: 1, longitude: Infinity },
    { latitude: '-12', longitude: '-77' }, { latitude: -12 }, [], 'bad']) {
    assert.throws(() => service().canonicalizeLocation({ ...validLocation, coordinates }), LocationError);
  }
});

test('malformed location values are rejected', () => {
  for (const value of [null, undefined, [], '', 5]) {
    assert.throws(() => service().canonicalizeLocation(value), LocationError);
  }
});

test('catalog controller returns standard public cacheable API responses', async () => {
  const controller = createLocationController(() => service());
  const res = response();
  await controller.countries({}, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.success, true);
  assert.equal(res.body.count, 3);
  assert.equal(res.headers['Cache-Control'], 'public, max-age=3600');
  const invalid = response();
  await controller.level({ params: { countryCode: 'PE', level: '2' }, query: { parentCode: 'bad' } }, invalid);
  assert.equal(invalid.statusCode, 400);
  assert.equal(invalid.body.code, 'INVALID_PARENT');
});

test('internal catalog errors do not expose diagnostics to public users', async () => {
  const controller = createLocationController(() => { throw new Error('private connection detail'); });
  const res = response();
  await controller.countries({}, res);
  assert.equal(res.statusCode, 503);
  assert.ok(!JSON.stringify(res.body).includes('private'));
});

test('invalid snapshots with missing countries, duplicates or broken ancestry cannot start the catalog service', () => {
  for (const change of [copy => copy.countries.pop(),
    copy => copy.countries[0].nodes.push(copy.countries[0].nodes[0]),
    copy => { copy.countries[0].nodes[2].parentCode = '99'; },
    copy => { copy.countries[1].levels.push({ key: 'district' }); }]) {
    const copy = structuredClone(catalog); change(copy);
    assert.throws(() => createLocationCatalogService({ catalog: copy, redisProvider: async () => null }));
  }
});
