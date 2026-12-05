import { createRemoteJWKSet, customFetch, jwtVerify } from 'jose';

export const guid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
export class AuthError extends Error {
  constructor(status) { super('not_authorized'); this.status = status; }
}

export async function discoverEntra({host, tenantId}) {
  if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.ciamlogin\.com$/.test(host) || !guid.test(tenantId)) {
    throw new Error('External ID host or tenant is invalid');
  }
  const origin = 'https://' + host;
  const path = '/' + tenantId.toLowerCase() + '/v2.0';
  const response = await fetch(origin + path + '/.well-known/openid-configuration', {
    redirect: 'error', signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error('External ID discovery failed');
  const {issuer,jwks} = validateMetadata(await response.json(), host, tenantId);
  return { issuer, key: createRemoteJWKSet(jwks, {
    timeoutDuration: 5000,
    [customFetch]: (url, init) => fetch(url, {...init,redirect:'error'}),
  }) };
}

export function validateMetadata(metadata,host,tenantId) {
  const tid = tenantId.toLowerCase();
  const tenantOrigins = new Set(['https://' + host, 'https://' + tid + '.ciamlogin.com']);
  const issuer = new URL(metadata.issuer);
  const jwks = new URL(metadata.jwks_uri);
  const trusted = u => tenantOrigins.has(u.origin) && !u.username && !u.password && !u.search && !u.hash;
  if (!trusted(issuer) || issuer.pathname.replace(/\/$/,'').toLowerCase() !== '/' + tid + '/v2.0' ||
      !trusted(jwks) || !jwks.pathname.toLowerCase().startsWith('/' + tid + '/')) {
    throw new Error('Unexpected External ID discovery properties');
  }
  return {issuer:metadata.issuer,jwks};
}

export function createAuthenticator({issuer, tenantId, audience, clients, scope, key}) {
  if (!guid.test(tenantId) || !guid.test(audience) || !Array.isArray(clients) ||
      clients.length === 0 || !clients.every(v => guid.test(v)) || !/^[\w.:-]+$/.test(scope ?? '')) {
    throw new Error('Complete the External ID application configuration');
  }
  const allowedClients = new Set(clients.map(v => v.toLowerCase()));
  return async function authenticate(authorization) {
    const match = /^Bearer ([\w-]+\.[\w-]+\.[\w-]+)$/i.exec(authorization ?? '');
    if (!match || authorization.length > 12000) throw new AuthError(401);
    let p;
    try {
      ({payload:p} = await jwtVerify(match[1], key, {
        algorithms: ['RS256'], issuer, audience, clockTolerance: 5,
        requiredClaims: ['exp', 'iat', 'nbf', 'tid', 'oid', 'sub', 'ver', 'azp'],
      }));
    } catch { throw new AuthError(401); }
    if (p.ver !== '2.0' || p.aud !== audience || typeof p.sub !== 'string' || !p.sub ||
        typeof p.oid !== 'string' || !guid.test(p.oid) || typeof p.tid !== 'string' ||
        p.tid.toLowerCase() !== tenantId.toLowerCase() || p.idtyp === 'app' ||
        typeof p.scp !== 'string' || typeof p.azp !== 'string' ||
        !allowedClients.has(p.azp.toLowerCase())) throw new AuthError(401);
    if (!p.scp.split(/ +/).includes(scope)) throw new AuthError(403);
    return {tenantId:p.tid.toLowerCase(), objectId:p.oid.toLowerCase()};
  };
}
