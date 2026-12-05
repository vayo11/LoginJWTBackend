import { createServer } from 'node:http';
import { AuthError } from './entra.mjs';
import { identifier } from './store.mjs';

export const json = (res,status,body) => {
  res.writeHead(status, {'content-type':'application/json; charset=utf-8','cache-control':'no-store',
    'x-content-type-options':'nosniff', ...(status === 401 ? {'www-authenticate':'Bearer'} : {})});
  res.end(JSON.stringify(body));
};
const errors = {400:'invalid_request',401:'invalid_token',403:'access_denied',404:'not_found',
  413:'request_too_large',415:'unsupported_media_type',503:'dependency_unavailable',500:'internal_error'};
const sendError = (res,status) => json(res,status,{error:errors[status]});
function fail(status) { throw new AuthError(status); }

async function input(req) {
  if ((req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase() !== 'application/json') fail(415);
  if (Number(req.headers['content-length']) > 2048) fail(413);
  let length=0; const parts=[];
  for await (const chunk of req) {
    length += chunk.length;
    if (length > 2048) fail(413);
    parts.push(chunk);
  }
  let data;
  try { data=JSON.parse(Buffer.concat(parts).toString('utf8')); } catch { fail(400); }
  if (!data || typeof data !== 'object' || Array.isArray(data) ||
      Object.keys(data).length !== 2 || typeof data.childId !== 'string' ||
      !identifier.test(data.childId) || typeof data.action !== 'string' ||
      !['child.profile.read','progress.read','record.read'].includes(data.action)) fail(400);
  return data;
}

export function buildIdentity({authenticate,resolveIdentity}) {
  return build('identity', 'GET', '/v1/identity/me', async (req,res) => {
    const principal = await authenticate(req.headers.authorization);
    const userId = await resolveIdentity(principal);
    if (!userId) fail(403);
    json(res,200,{userId});
  });
}

export function buildAccess({authenticate,resolveUserId,allowed}) {
  return build('access', 'POST', '/v1/access/check', async (req,res) => {
    await authenticate(req.headers.authorization);
    const {childId,action}=await input(req);
    const userId=await resolveUserId(req.headers.authorization);
    const granted=await allowed(userId,childId,action);
    json(res,granted ? 200 : 403,{allowed:granted});
  });
}

export function identityClient(origin) {
  const url=new URL(origin);
  if (url.origin !== origin || url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port) {
    throw new Error('Use a loopback Identity URL with explicit port for this local pilot');
  }
  return async authorization => {
    try {
      const res=await fetch(origin+'/v1/identity/me',{
        headers:{authorization},redirect:'error',signal:AbortSignal.timeout(2000)});
      if ([401,403].includes(res.status)) fail(res.status);
      if (!res.ok) fail(503);
      const {userId}=await res.json();
      if (typeof userId !== 'string' || !identifier.test(userId)) fail(503);
      return userId;
    } catch(e) { if(e instanceof AuthError) throw e; fail(503); }
  };
}

function build(service, method, route, handle) {
  return createServer({maxHeaderSize:16384,requestTimeout:10000,headersTimeout:5000}, async (req,res) => {
    try {
      if (req.url === '/healthz' && req.method === 'GET') return json(res,200,{service,status:'up'});
      if (req.url !== route || req.method !== method) return sendError(res,404);
      await handle(req,res);
    } catch(e) {
      if (!res.headersSent && !res.destroyed) sendError(res, e instanceof AuthError ? e.status : 500);
    }
  });
}
