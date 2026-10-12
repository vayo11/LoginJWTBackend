'use strict';

const KEY_PATTERN = /^autismoamigo:locations:v1:[a-f0-9]{16}:(?:countries|(?:PE|CO|CL):(?:complete|[1-3]:(?:root|[A-Z0-9._-]{1,32})))$/;

function cacheError() {
  const error = new Error('El caché de ubicaciones no está disponible.');
  error.code = 'LOCATION_CACHE_UNAVAILABLE';
  return error;
}

function configuration(env) {
  const host = typeof env.LOCATION_REDIS_HOST === 'string' ? env.LOCATION_REDIS_HOST.trim().toLowerCase() : '';
  const password = env.LOCATION_REDIS_PASSWORD;
  if (!host || typeof password !== 'string' || !password) return null;
  const rawPort = env.LOCATION_REDIS_PORT || '10000';
  const port = Number(rawPort);
  if (!/^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?$/.test(host) ||
      !host.endsWith('.redis.azure.net') || host.includes('..') ||
      !/^\d+$/.test(String(rawPort)) || !Number.isInteger(port) || port < 1 || port > 65535 ||
      password.length > 4096 || /\p{Cc}/u.test(password)) throw cacheError();
  return { host, port, password };
}

async function within(promise, timeoutMs) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(cacheError()), timeoutMs);
    })]);
  } finally { clearTimeout(timer); }
}

/**
 * Owns only a dedicated geography cluster. It never imports config/redis.js,
 * touches notification/legacy keys, or exposes the underlying cluster client.
 * node-redis 5.8.2 clusters have isOpen but no isReady, so readiness is tracked
 * only after connect() finishes topology discovery and eager master connection.
 */
function createLocationRedisProvider({
  env = process.env,
  clusterFactory = options => require('redis').createCluster(options),
  now = Date.now,
  retryAfterMs = 60000,
  responseWaitMs = 1000,
  startupTimeoutMs = 7000,
  commandTimeoutMs = 1200,
} = {}) {
  let active = null;
  let unavailableUntil = 0;
  let state = 'unconfigured';

  function destroyOwned(record) {
    if (record.draining) return;
    record.draining = true;
    const closeNode = node => {
      try { if (node.isOpen !== false) return Promise.resolve(node.destroy()).catch(() => {}); }
      catch {}
    };
    const closeNodes = () => {
      const pending = [], seen = new Set();
      for (const group of ['masters', 'replicas']) {
        try {
          for (const node of record.client[group] || []) {
            if (!node.client || seen.has(node.client)) continue;
            const ownedClient = node.client;
            seen.add(ownedClient);
            // node-redis 5.8.2 can leak a late TLS socket if destroy() is called
            // during connect(). Its public connectPromise includes auth. Wait
            // for that bounded work, then close the captured owned client.
            if (node.connectPromise) pending.push(Promise.resolve(node.connectPromise)
              .then(() => closeNode(ownedClient), () => closeNode(ownedClient)));
            else closeNode(ownedClient);
          }
        } catch {}
      }
      return pending;
    };
    (async () => {
      // Ready nodes close immediately, rejecting their pending commands. Nodes
      // still connecting finish under socket deadlines; no replacement overlaps.
      await Promise.allSettled(closeNodes());
      await Promise.allSettled([record.connection, ...record.work]);
      // MOVED/discovery may have added nodes while the operation was settling.
      await Promise.allSettled(closeNodes());
      try { await record.client.destroy(); } catch {}
      // Aggregate destroy can throw on an already-closed first master in 5.8.2.
      await Promise.allSettled(closeNodes());
    })().finally(() => {
      if (active === record) active = null;
    }).catch(() => {});
  }

  function retire(record) {
    if (record.retired) return;
    record.retired = true;
    record.ready = false;
    clearTimeout(record.startupTimer);
    unavailableUntil = now() + retryAfterMs;
    state = 'cooldown';
    destroyOwned(record);
  }

  function assertKey(key) {
    if (typeof key !== 'string' || !KEY_PATTERN.test(key)) throw cacheError();
  }

  async function execute(record, command, args) {
    if (record.retired || !record.ready || active !== record) throw cacheError();
    const work = Promise.resolve().then(() => record.client[command](...args));
    // Retain raw work so a late topology discovery is fully drained before
    // another owned cluster can be created.
    record.work.add(work);
    const settled = () => record.work.delete(work);
    work.then(settled, settled);
    try { return await within(work, commandTimeoutMs); }
    catch { retire(record); throw cacheError(); }
  }

  function start(config) {
    const socket = {
      tls: true,
      servername: config.host,
      rejectUnauthorized: true,
      connectTimeout: 2000,
      // Recover through the provider cooldown, avoiding opaque in-progress
      // internal reconnects that cannot be safely cancelled in redis 5.8.2.
      reconnectStrategy: false,
      socketTimeout: 10000,
    };
    const client = clusterFactory({
      rootNodes: [{ socket: {
        ...socket, host: config.host, port: config.port,
        // The temporary discovery socket is not tracked by cluster.destroy().
        // Bound stalled CLUSTER SLOTS on this short-lived connection.
        socketTimeout: 2500,
        reconnectStrategy: false,
      } }],
      defaults: {
        username: 'default',
        // A single in-flight PING keeps healthy idle sockets active; a stalled
        // AUTH/PING still reaches socketTimeout without an endless retry loop.
        pingInterval: 5000,
        password: config.password,
        socket,
        disableOfflineQueue: true,
        commandsQueueMaxLength: 32,
      },
      useReplicas: false,
      minimizeConnections: false,
      maxCommandRedirections: 3,
    });
    const record = { client, ready: false, retired: false, draining: false, work: new Set(),
      startupTimer: null, connection: null, facade: null };
    active = record;
    state = 'connecting';
    // Consume root/discovery errors without logging raw errors or configuration.
    client.on('error', () => {});
    record.facade = Object.freeze({
      get(key) {
        assertKey(key);
        return execute(record, 'get', [key]);
      },
      set(key, value, options) {
        assertKey(key);
        if (typeof value !== 'string' || Buffer.byteLength(value, 'utf8') > 1024 * 1024 ||
            !options || !Number.isInteger(options.EX) || options.EX < 1 || options.EX > 86400 ||
            Object.keys(options).some(key => key !== 'EX')) throw cacheError();
        return execute(record, 'set', [key, value, { EX: options.EX }]);
      },
    });
    record.startupTimer = setTimeout(() => retire(record), startupTimeoutMs);
    record.connection = Promise.resolve().then(() => client.connect()).then(() => {
      if (record.retired || active !== record) return null;
      clearTimeout(record.startupTimer);
      record.ready = true;
      state = 'ready';
      return record.facade;
    }, () => { retire(record); return null; });
    return record;
  }

  async function provider() {
    if (active?.retired) return null;
    if (active?.ready) {
      if (active.client.isOpen) return active.facade;
      retire(active);
    }
    if (now() < unavailableUntil) return null;
    try {
      if (!active) {
        const config = configuration(env);
        if (!config) { state = 'unconfigured'; return null; }
        start(config);
      }
      // A short HTTP wait does not cancel a healthy but slower TLS discovery.
      // Startup has a retirement deadline; bounded cleanup owns only our sockets.
      try { return await within(active.connection, responseWaitMs); }
      catch { return null; }
    } catch {
      if (active) retire(active);
      else { unavailableUntil = now() + retryAfterMs; state = 'cooldown'; }
      return null;
    }
  }

  // Internal diagnostics only: no hostname, password, URL, or raw error detail.
  provider.status = () => ({ state });
  return provider;
}

module.exports = { createLocationRedisProvider };
