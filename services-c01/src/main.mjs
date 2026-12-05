import { createAuthenticator, discoverEntra } from './entra.mjs';
import { buildAccess, buildIdentity, identityClient } from './http.mjs';
import { readAccessGrants, readIdentityLinks } from './store.mjs';

try {
  const service=process.argv[2];
  if (!['identity','access'].includes(service) || process.env.C01_MODE !== 'local') {
    throw new Error('This pilot supports local execution only');
  }
  const env=process.env;
  const tenantId=env.ENTRA_TENANT_ID;
  const port=Number(env.PORT ?? (service === 'identity' ? 5111 : 5112));
  if (!Number.isInteger(port)||port<1024||port>65535) throw new Error('Invalid port');
  const oidc=await discoverEntra({host:env.ENTRA_HOST,tenantId});
  const authenticate=createAuthenticator({...oidc,tenantId,audience:env.ENTRA_API_CLIENT_ID,
    clients:(env.ENTRA_ALLOWED_CLIENTS ?? '').split(',').map(v=>v.trim()).filter(Boolean),
    scope:env.ENTRA_REQUIRED_SCOPE});
  const server=service === 'identity'
    ?buildIdentity({authenticate,resolveIdentity:await readIdentityLinks(env.IDENTITY_LINKS_FILE)})
    :buildAccess({authenticate,resolveUserId:identityClient(env.IDENTITY_ORIGIN),
      allowed:await readAccessGrants(env.ACCESS_GRANTS_FILE)});
  server.on('error', err=>{console.error(service+': '+(err.code ?? 'start_failed'));process.exitCode=1;});
  server.listen(port,'127.0.0.1',()=>console.log(service+' listening on 127.0.0.1:'+port));
} catch(e) {
  console.error('C01 startup failed: '+e.message);
  process.exitCode=1;
}
