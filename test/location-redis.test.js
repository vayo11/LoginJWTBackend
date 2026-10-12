'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createLocationRedisProvider } = require('../services/locationRedis');
const { createLocationCatalogService } = require('../services/locationCatalog');
const { catalog } = require('./location.fixture');

const env = {
  LOCATION_REDIS_HOST: 'fixture.region.redis.azure.net',
  LOCATION_REDIS_PASSWORD: 'synthetic-key-with+/=reserved-characters',
};
const key = 'autismoamigo:locations:v1:0123456789abcdef:countries';
const sleep = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));

function fixture({ connect, get, set } = {}) {
  const client = new EventEmitter();
  const values = new Map();
  const calls = { connect: 0, destroy: 0, get: [], set: [] };
  client.isOpen = false; // Real 5.8.2 cluster deliberately has no isReady getter.
  client.connect = async () => {
    calls.connect++; client.isOpen = true;
    if (connect) await connect(client);
    return client;
  };
  client.destroy = () => { calls.destroy++; client.isOpen = false; };
  client.get = async key => { calls.get.push(key); return get ? get(key) : values.get(key) ?? null; };
  client.set = async (key, value, options) => {
    calls.set.push({ key, value, options });
    if (set) return set(key, value, options);
    values.set(key, value); return 'OK';
  };
  return { client, calls, values };
}

test('geography cluster applies auth, TLS, verified SNI, queue limits and bounded retries to every shard', async () => {
  const f = fixture();
  let options;
  const provider = createLocationRedisProvider({ env, clusterFactory: config => { options = config; return f.client; } });
  const facade = await provider();
  assert.ok(facade);
  assert.equal(f.client.isReady, undefined);
  assert.equal(options.rootNodes[0].socket.host, env.LOCATION_REDIS_HOST);
  assert.equal(options.rootNodes[0].socket.port, 10000);
  assert.equal(options.rootNodes[0].socket.socketTimeout, 2500);
  assert.equal(options.defaults.username, 'default');
  assert.equal(options.defaults.password, env.LOCATION_REDIS_PASSWORD);
  assert.equal(options.defaults.socket.tls, true);
  assert.equal(options.defaults.socket.rejectUnauthorized, true);
  assert.equal(options.defaults.socket.servername, env.LOCATION_REDIS_HOST);
  assert.equal(options.defaults.socket.socketTimeout, 10000);
  assert.equal(options.defaults.pingInterval, 5000);
  assert.equal(options.defaults.disableOfflineQueue, true);
  assert.equal(options.defaults.commandsQueueMaxLength, 32);
  assert.equal(options.defaults.socket.reconnectStrategy, false);
  assert.equal(options.useReplicas, false);
  assert.equal(options.minimizeConnections, false);
  assert.equal(options.maxCommandRedirections, 3);
  assert.ok(!JSON.stringify(options.rootNodes).includes(env.LOCATION_REDIS_PASSWORD));
});

test('missing, partial or malformed settings never create a cluster or fall back to the old Redis client', async () => {
  for (const input of [{}, { LOCATION_REDIS_HOST: env.LOCATION_REDIS_HOST },
    { LOCATION_REDIS_PASSWORD: 'synthetic' }, { ...env, LOCATION_REDIS_HOST: 'redis://wrong-host' },
    { ...env, LOCATION_REDIS_HOST: 'other.example.test' }, { ...env, LOCATION_REDIS_PORT: '0' },
    { ...env, LOCATION_REDIS_PORT: '10000/path' }, { ...env, LOCATION_REDIS_PASSWORD: 'bad\nkey' }]) {
    let created = 0;
    const provider = createLocationRedisProvider({ env: input, clusterFactory: () => { created++; return fixture().client; } });
    assert.equal(await provider(), null);
    assert.equal(created, 0);
    assert.ok(!JSON.stringify(provider.status()).includes(input.LOCATION_REDIS_PASSWORD || 'nonexistent-secret'));
  }
});

test('dedicated provider never imports legacy configuration and requires redis only after complete configuration', async () => {
  const source = fs.readFileSync(path.join(__dirname, '../services/locationRedis.js'), 'utf8');
  const loaded = [];
  const f = fixture();
  const module = { exports: {} };
  const context = vm.createContext({ module, exports: module.exports, process: { env }, Buffer, Date, Promise,
    setTimeout, clearTimeout,
    require(name) { loaded.push(name); assert.equal(name, 'redis'); return { createCluster: () => f.client }; },
  });
  vm.runInContext(source, context);
  assert.deepEqual(loaded, []);
  const provider = module.exports.createLocationRedisProvider();
  assert.ok(await provider());
  assert.deepEqual(loaded, ['redis']);
});

test('concurrent callers share one topology discovery and use connect completion rather than isOpen as readiness', async () => {
  let release;
  const f = fixture({ connect: () => new Promise(resolve => { release = resolve; }) });
  let created = 0;
  const provider = createLocationRedisProvider({ env, clusterFactory: () => { created++; return f.client; }, responseWaitMs: 100 });
  const promises = Array.from({ length: 20 }, () => provider());
  await sleep(5);
  assert.equal(f.client.isOpen, true);
  assert.equal(provider.status().state, 'connecting');
  assert.equal(f.calls.connect, 1);
  release();
  const facades = await Promise.all(promises);
  assert.ok(facades.every(value => value === facades[0]));
  assert.equal(created, 1);
  assert.equal(provider.status().state, 'ready');
});

test('a slow but valid discovery becomes available after the short caller wait', async () => {
  let release;
  const f = fixture({ connect: () => new Promise(resolve => { release = resolve; }) });
  const provider = createLocationRedisProvider({ env, clusterFactory: () => f.client, responseWaitMs: 5, startupTimeoutMs: 100 });
  assert.equal(await provider(), null);
  assert.equal(f.calls.destroy, 0);
  release(); await sleep(1);
  const facade = await provider();
  assert.ok(facade);
  assert.equal(await facade.set(key, 'public catalog', { EX: 86400 }), 'OK');
  assert.equal(await facade.get(key), 'public catalog');
  assert.equal(f.calls.connect, 1);
});

test('stalled discovery is retired at its hard deadline and can recover on a fresh cluster after cooldown', async () => {
  let clock = 0;
  let release;
  const failed = fixture({ connect: () => new Promise(resolve => { release = resolve; }) });
  const healthy = fixture();
  let created = 0;
  const provider = createLocationRedisProvider({ env, now: () => clock, retryAfterMs: 60,
    responseWaitMs: 3, startupTimeoutMs: 10,
    clusterFactory: () => ++created === 1 ? failed.client : healthy.client });
  assert.equal(await provider(), null);
  await sleep(15);
  assert.equal(provider.status().state, 'cooldown');
  assert.equal(failed.calls.destroy, 0); // Do not destroy while TLS/auth work is pending.
  assert.equal(await provider(), null);
  clock = 61;
  assert.equal(await provider(), null); // No overlap even after cooldown.
  assert.equal(created, 1);
  release(); await sleep(1);
  assert.ok(failed.calls.destroy >= 1);
  const facade = await provider();
  assert.ok(facade);
  assert.equal(provider.status().state, 'ready');
  assert.equal(healthy.calls.destroy, 0);
});

test('rejected discovery and auth errors are swallowed without returning credentials or raw diagnostics', async () => {
  const f = fixture({ connect: async client => {
    const error = new Error(`WRONGPASS ${env.LOCATION_REDIS_PASSWORD}`);
    client.emit('error', error);
    throw error;
  } });
  const provider = createLocationRedisProvider({ env, clusterFactory: () => f.client });
  assert.equal(await provider(), null);
  assert.deepEqual(provider.status(), { state: 'cooldown' });
  await sleep(1);
  assert.ok(f.calls.destroy >= 1);
});

test('only geography GET and expiring SET are exposed; notification keys and administration cannot be reached', async () => {
  const f = fixture();
  const provider = createLocationRedisProvider({ env, clusterFactory: () => f.client });
  const facade = await provider();
  assert.deepEqual(Object.keys(facade).sort(), ['get', 'set']);
  for (const badKey of ['notification:1', 'ubicaciones:paises', 'test_connection', '*',
    'autismoamigo:locations:v1:wrong:countries', key + ':extra']) {
    assert.throws(() => facade.get(badKey), { code: 'LOCATION_CACHE_UNAVAILABLE' });
    assert.throws(() => facade.set(badKey, '{}', { EX: 60 }), { code: 'LOCATION_CACHE_UNAVAILABLE' });
  }
  for (const options of [{}, { EX: 0 }, { EX: 86401 }, { EX: 60, NX: true }]) {
    assert.throws(() => facade.set(key, '{}', options), { code: 'LOCATION_CACHE_UNAVAILABLE' });
  }
  assert.equal(f.calls.get.length, 0);
  assert.equal(f.calls.set.length, 0);
});

for (const command of ['get', 'set']) {
  test(`${command.toUpperCase()} timeout destroys only the owned cluster and recovers after cooldown`, async () => {
    let clock = 0, release;
    const bad = fixture({ [command]: () => new Promise(resolve => { release = resolve; }) });
    const good = fixture();
    let created = 0;
    const provider = createLocationRedisProvider({ env, now: () => clock, retryAfterMs: 60, commandTimeoutMs: 5,
      clusterFactory: () => ++created === 1 ? bad.client : good.client });
    const facade = await provider();
    await assert.rejects(command === 'get' ? facade.get(key) : facade.set(key, '{}', { EX: 60 }), { code: 'LOCATION_CACHE_UNAVAILABLE' });
    assert.equal(await provider(), null);
    clock = 61;
    assert.equal(await provider(), null); // No overlapping cluster while raw work is unresolved.
    assert.equal(created, 1);
    release('late'); await sleep(1);
    assert.ok(bad.calls.destroy >= 1);
    const recovered = await provider();
    assert.ok(recovered);
    assert.equal(good.calls.destroy, 0);
    assert.equal(await recovered.set(key, '{}', { EX: 60 }), 'OK');
  });
}

test('command authentication errors are replaced with a fixed safe error', async () => {
  const f = fixture({ get: async () => { throw new Error(`NOPERM ${env.LOCATION_REDIS_PASSWORD}`); } });
  const provider = createLocationRedisProvider({ env, clusterFactory: () => f.client });
  const facade = await provider();
  await assert.rejects(facade.get(key), error => {
    assert.equal(error.code, 'LOCATION_CACHE_UNAVAILABLE');
    assert.ok(!error.message.includes('NOPERM'));
    assert.ok(!error.message.includes(env.LOCATION_REDIS_PASSWORD));
    assert.equal(error.cause, undefined);
    return true;
  });
});

test('idle healthy master connections remain reusable across the catalog memory window', async () => {
  let clock = 0, options;
  const f = fixture();
  const provider = createLocationRedisProvider({ env, now: () => clock,
    clusterFactory: config => { options = config; return f.client; } });
  const api = createLocationCatalogService({ catalog, redisProvider: provider, now: () => clock });
  assert.equal((await api.listCountries()).source, 'catalog');
  clock = 31000;
  assert.equal((await api.listCountries()).source, 'redis');
  assert.equal(f.calls.connect, 1);
  assert.equal(f.calls.destroy, 0);
  assert.equal(options.defaults.socket.socketTimeout, 10000);
  assert.equal(options.defaults.pingInterval, 5000);
});

test('a closed cluster is retired and re-created, without trusting stale readiness', async () => {
  let clock = 0, created = 0;
  const one = fixture(), two = fixture();
  const provider = createLocationRedisProvider({ env, now: () => clock, retryAfterMs: 60,
    clusterFactory: () => ++created === 1 ? one.client : two.client });
  assert.ok(await provider());
  one.client.isOpen = false;
  assert.equal(await provider(), null);
  await sleep(1);
  clock = 61;
  assert.ok(await provider());
  assert.equal(created, 2);
});

test('retirement closes later owned masters even when aggregate destroy throws on an already-closed first master', async () => {
  const first = { isOpen: false, destroy() { throw new Error('ClientClosedError'); } };
  let secondDestroys = 0;
  const second = { isOpen: true, destroy() { secondDestroys++; this.isOpen = false; } };
  const f = fixture({ get: async () => { throw new Error('ClientClosedError'); } });
  f.client.masters = [{ client: first }, { client: second }];
  f.client.replicas = [];
  f.client.destroy = () => { f.client.isOpen = false; first.destroy(); second.destroy(); };
  const provider = createLocationRedisProvider({ env, clusterFactory: () => f.client });
  const facade = await provider();
  await assert.rejects(facade.get(key), { code: 'LOCATION_CACHE_UNAVAILABLE' });
  assert.equal(second.isOpen, false);
  assert.equal(secondDestroys, 1);
});


test('retirement defers a connecting master until its public connectPromise settles', async () => {
  let release, destroyed = 0, created = 0, clock = 0;
  const pending = new Promise(resolve => { release = resolve; });
  const node = { isOpen: true, destroy() { destroyed++; this.isOpen = false; } };
  const f = fixture({ connect: () => pending });
  f.client.masters = [{ client: node, connectPromise: pending }];
  const provider = createLocationRedisProvider({ env, now: () => clock,
    responseWaitMs: 2, startupTimeoutMs: 5, retryAfterMs: 10,
    clusterFactory: () => { created++; return f.client; } });
  assert.equal(await provider(), null);
  await sleep(10);
  assert.equal(destroyed, 0);
  clock = 100;
  assert.equal(await provider(), null);
  assert.equal(created, 1);
  release(); await sleep(1);
  assert.equal(destroyed, 1);
  assert.equal(node.isOpen, false);
  assert.ok(f.calls.destroy >= 1);
});
