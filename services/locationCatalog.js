'use strict';

const crypto = require('node:crypto');
const { createLocationRedisProvider } = require('./locationRedis');

const SUPPORTED_COUNTRIES = new Set(['PE', 'CO', 'CL']);
const CACHE_PREFIX = 'autismoamigo:locations:v1';

class LocationError extends Error {
  constructor(message, code = 'INVALID_LOCATION', status = 400, field = 'location') {
    super(message);
    this.name = 'LocationError';
    this.code = code;
    this.status = status;
    this.field = field;
  }
}

// Legacy injectable helper retained for compatibility and isolated tests. The
// public catalog defaults to createLocationRedisProvider, never this helper.
// Reuse the existing Redis client without changing its credentials, connection
// settings, listeners, or lifecycle. This supports the unchanged Azure config
// and the sanitized repository config, which reads REDIS_URL from its environment.
// Only public geographic catalogs are cached; never addresses or coordinates.
function createRedisProvider({
  clientProvider = () => require('../config/redis').clientredis,
  retryAfterMs = 60000,
} = {}) {
  let connecting;
  let unavailableUntil = 0;
  return async function getRedis() {
    if (Date.now() < unavailableUntil) return null;
    let client;
    try { client = clientProvider(); } catch { return null; }
    if (!client) return null;
    if (client.isReady) return client;
    // Avoid node-redis's implicit localhost fallback when REDIS_URL is unset.
    // Inspect presence only: never copy, log, or expose the configured URL.
    if (!client.options?.url) return null;
    if (connecting) return connecting;
    // Another existing consumer may already be connecting the shared client.
    if (client.isOpen) return null;
    connecting = (async () => {
      try {
        await bounded(client.connect());
        return client.isReady ? client : null;
      } catch {
        unavailableUntil = Date.now() + retryAfterMs;
        return null;
      } finally {
        connecting = null;
      }
    })();
    return connecting;
  };
}

async function bounded(promise, timeoutMs = 1500) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Catalog cache timeout')), timeoutMs); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function createLocationCatalogService({
  catalog, redisProvider = createLocationRedisProvider(), cacheTtl = 86400,
  memoryTtlMs = 30000, cacheRetryAfterMs = 60000, cacheTimeoutMs = 1500, now = Date.now,
} = {}) {
  const snapshot = catalog || require('../data/location-catalog.json');
  if (snapshot.schemaVersion !== 1 || typeof snapshot.version !== 'string' || !Array.isArray(snapshot.countries)) {
    throw new Error('Invalid location catalog snapshot');
  }
  const countries = new Map();
  for (const country of snapshot.countries) {
    if (!SUPPORTED_COUNTRIES.has(country.code) || countries.has(country.code) || !Array.isArray(country.levels) ||
        country.levels.length !== (country.code === 'CO' ? 2 : 3) || !Array.isArray(country.nodes)) {
      throw new Error('Invalid location catalog country');
    }
    const nodes = new Map();
    const countryNodes = country.nodes.map(node => ({
      ...node,
      level: typeof node.level === 'string' ? country.levels.findIndex(level => level.key === node.level) + 1 : node.level,
    }));
    for (const node of countryNodes) {
      if (!Number.isInteger(node.level) || node.level < 1 || node.level > country.levels.length ||
          typeof node.code !== 'string' || !/^[A-Z0-9._-]{1,32}$/.test(node.code) ||
          typeof node.name !== 'string' || !node.name.trim() || nodes.has(`${node.level}:${node.code}`)) {
        throw new Error('Invalid location catalog node');
      }
      nodes.set(`${node.level}:${node.code}`, node);
    }
    for (const node of nodes.values()) {
      if (node.level === 1 ? node.parentCode !== null : !nodes.has(`${node.level - 1}:${node.parentCode}`)) {
        throw new Error('Invalid location catalog ancestry');
      }
    }
    countries.set(country.code, { ...country, nodes: countryNodes, nodeIndex: nodes });
  }
  if (countries.size !== SUPPORTED_COUNTRIES.size) throw new Error('Incomplete location country catalog');
  const snapshotDigest = crypto.createHash('sha256').update(JSON.stringify(snapshot)).digest('hex').slice(0, 16);
  const namespace = `${CACHE_PREFIX}:${snapshotDigest}`;
  const memoized = new Map();
  const inFlight = new Map();
  let cacheUnavailableUntil = 0;

  function getCountry(rawCode) {
    if (typeof rawCode !== 'string' || !SUPPORTED_COUNTRIES.has(rawCode.toUpperCase())) {
      throw new LocationError('Selecciona Perú, Colombia o Chile.', 'INVALID_COUNTRY', 400, 'location.countryCode');
    }
    return countries.get(rawCode.toUpperCase());
  }

  async function cachedCollection(key, data) {
    const recent = memoized.get(key);
    if (recent && recent.expiresAt > now()) return recent.result;
    if (inFlight.has(key)) return inFlight.get(key);
    const pending = (async () => {
      const encoded = JSON.stringify({ schemaVersion: 1, version: snapshot.version, data });
      let result = { data, version: snapshot.version, source: 'catalog' };
      if (now() >= cacheUnavailableUntil) {
        try {
          const client = await bounded(Promise.resolve().then(redisProvider), cacheTimeoutMs);
          if (client) {
            const cached = await bounded(client.get(`${namespace}:${key}`), cacheTimeoutMs);
            // The packaged, versioned catalog remains authoritative, even when a
            // cache entry was corrupted. Never accept arbitrary labels from Redis.
            if (cached === encoded) result = { data, version: snapshot.version, source: 'redis' };
            else await bounded(client.set(`${namespace}:${key}`, encoded, { EX: cacheTtl }));
          }
        } catch {
          // Limit cache operations during an outage. The provider owns connection
          // recovery; the catalog service never changes client lifecycle itself.
          cacheUnavailableUntil = now() + cacheRetryAfterMs;
        }
      }
      memoized.set(key, { result, expiresAt: now() + memoryTtlMs });
      return result;
    })();
    inFlight.set(key, pending);
    try { return await pending; } finally { inFlight.delete(key); }
  }

  async function listCountries() {
    const data = [...countries.values()].map(({ code, name, levels }) => {
      const provenance = snapshot.provenance?.find(item => item.countryCode === code);
      const source = provenance ? {
        publisher: provenance.publisher,
        title: provenance.title,
        url: provenance.sourceUrl,
        attribution: provenance.attribution,
        dataDate: provenance.dataDate,
        verifiedAgainstDate: provenance.verifiedAgainstDate || null,
        retrievedAt: provenance.retrievedAt,
        license: { id: provenance.license.id, url: provenance.license.url },
        catalogPath: `/locations/${code}/catalog`,
      } : null;
      return { code, name, levels, source };
    });
    return cachedCollection('countries', data);
  }

  async function listLevel(countryCode, rawLevel, parentCode) {
    const country = getCountry(countryCode);
    const level = typeof rawLevel === 'number' ? rawLevel : (/^[1-3]$/.test(rawLevel) ? Number(rawLevel) : NaN);
    if (!Number.isInteger(level) || level < 1 || level > country.levels.length) {
      throw new LocationError('El nivel administrativo no es válido.', 'INVALID_LEVEL');
    }
    if (level === 1 && parentCode !== undefined && parentCode !== null && parentCode !== '') {
      throw new LocationError('El primer nivel no admite una ubicación superior.', 'INVALID_PARENT');
    }
    if (level > 1 && (typeof parentCode !== 'string' || !country.nodeIndex.has(`${level - 1}:${parentCode}`))) {
      throw new LocationError('Selecciona primero la ubicación superior.', 'INVALID_PARENT');
    }
    const data = country.nodes.filter(node => node.level === level && (level === 1 || node.parentCode === parentCode));
    return cachedCollection(`${country.code}:${level}:${level === 1 ? 'root' : parentCode}`, data);
  }

  async function getCountryDataset(countryCode) {
    const { code, name, levels, nodes } = getCountry(countryCode);
    const provenance = snapshot.provenance?.find(item => item.countryCode === code) || null;
    return cachedCollection(`${code}:complete`, { schemaVersion: 1, code, name, levels, nodes, provenance });
  }

  function canonicalizeLocation(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw new LocationError('Completa los datos de tu ubicación.');
    }
    const country = getCountry(input.countryCode);
    if (!Array.isArray(input.levels) || input.levels.length !== country.levels.length) {
      throw new LocationError('Completa todos los niveles de tu ubicación.', 'INVALID_HIERARCHY', 400, 'location.levels');
    }
    let parentCode = null;
    const levels = input.levels.map((selection, index) => {
      const code = selection && typeof selection === 'object' && !Array.isArray(selection) ? selection.code : null;
      const node = typeof code === 'string' ? country.nodeIndex.get(`${index + 1}:${code}`) : undefined;
      if (!node || node.parentCode !== parentCode) {
        throw new LocationError('La ubicación seleccionada no corresponde al país o al nivel anterior.',
          'INVALID_HIERARCHY', 400, `location.levels.${index}`);
      }
      parentCode = node.code;
      return { key: country.levels[index].key, code: node.code, name: node.name };
    });
    if (typeof input.addressLine !== 'string' || /\p{Cc}/u.test(input.addressLine)) {
      throw new LocationError('Ingresa una dirección válida.', 'INVALID_ADDRESS', 400, 'location.addressLine');
    }
    const addressLine = input.addressLine.trim().replace(/\s+/gu, ' ');
    if (addressLine.length < 5 || addressLine.length > 240) {
      throw new LocationError('La dirección debe tener entre 5 y 240 caracteres.', 'INVALID_ADDRESS', 400, 'location.addressLine');
    }
    let coordinates = null;
    if (input.coordinates !== undefined && input.coordinates !== null) {
      const value = input.coordinates;
      if (!value || typeof value !== 'object' || Array.isArray(value) ||
          typeof value.latitude !== 'number' || typeof value.longitude !== 'number' ||
          !Number.isFinite(value.latitude) || !Number.isFinite(value.longitude) ||
          value.latitude < -90 || value.latitude > 90 || value.longitude < -180 || value.longitude > 180) {
        throw new LocationError('Selecciona un punto válido en el mapa.', 'INVALID_COORDINATES', 400, 'location.coordinates');
      }
      coordinates = { latitude: Number(value.latitude.toFixed(6)), longitude: Number(value.longitude.toFixed(6)) };
    }
    return {
      schemaVersion: 1,
      catalogVersion: snapshot.version,
      countryCode: country.code,
      countryName: country.name,
      levels,
      addressLine,
      coordinates,
    };
  }

  return { listCountries, listLevel, getCountryDataset, canonicalizeLocation, version: snapshot.version };
}

let defaultService;
function getLocationCatalog() {
  if (!defaultService) defaultService = createLocationCatalogService();
  return defaultService;
}

module.exports = { createLocationCatalogService, createRedisProvider, getLocationCatalog, LocationError };
