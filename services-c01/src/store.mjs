import { readFile } from 'node:fs/promises';
import { guid } from './entra.mjs';

export const identifier = /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/;
const key = p => p.tenantId + ':' + p.objectId;

export async function readIdentityLinks(path) {
  const items = JSON.parse(await readFile(path, 'utf8'));
  if (!Array.isArray(items)) throw new Error('Invalid identity file');
  const links = new Map();
  const users = new Set();
  for (const x of items) {
    if (!guid.test(x?.tenantId ?? '') || !guid.test(x?.objectId ?? '') ||
        !identifier.test(x?.userId ?? '')) throw new Error('Invalid identity record');
    const k = key({tenantId:x.tenantId.toLowerCase(),objectId:x.objectId.toLowerCase()});
    if (links.has(k) || users.has(x.userId)) throw new Error('Duplicate identity link');
    links.set(k, x.userId);
    users.add(x.userId);
  }
  return p => links.get(key(p));
}

const roleActions = Object.freeze({
  parent: ['child.profile.read', 'progress.read'],
  therapist: ['child.profile.read', 'progress.read', 'record.read'],
});

export async function readAccessGrants(path) {
  const items = JSON.parse(await readFile(path, 'utf8'));
  if (!Array.isArray(items)) throw new Error('Invalid grants file');
  const grants = new Map();
  for (const x of items) {
    if (!identifier.test(x?.userId ?? '') || !identifier.test(x?.childId ?? '') ||
        !Object.hasOwn(roleActions, x?.role) || typeof x.active !== 'boolean') {
      throw new Error('Invalid or unsupported role grant');
    }
    const k = x.userId + ':' + x.childId;
    const rows = grants.get(k) ?? new Map();
    if (rows.has(x.role)) throw new Error('Duplicate role grant');
    rows.set(x.role, x.active);
    grants.set(k, rows);
  }
  return (userId, childId, action) => {
    const rows = grants.get(userId + ':' + childId);
    return !!rows && [...rows].some(([role,active]) => active && roleActions[role].includes(action));
  };
}
