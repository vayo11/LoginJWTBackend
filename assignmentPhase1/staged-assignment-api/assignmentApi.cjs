'use strict';
// PREPARATION ONLY. Dependency-injected composition; no app, route mount, DB
// driver, environment switch, bootstrap, legacy endpoint or network operation.
const {createService: createDirectory, parseQuery} = require('../backend/adminAssignmentDirectory.js');
const {createAssignmentWriter, input} = require('../staged-write/adminAssignmentWrite.js');
const ROLES = new Set(['admin', 'superadmin']);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const fail = (code, status = 503) => Object.assign(new Error(code), {code, status});
const PENDING = 'Guardar no está habilitado: falta verificar la fase de un solo niño, los escritores coordinados y la compatibilidad de planes, registro y llamadas.';
function id(value) {
  // The sanitized schema uses signed INT external identifiers. Do not silently
  // accept unsigned-BIGINT identifiers unsupported by that schema.
  if (typeof value !== 'string' || !/^[1-9]\d{0,9}$/.test(value) || BigInt(value) > 2147483647n) throw fail('ASSIGNMENT_COHORT_NOT_READY');
  return value;
}
const nullableId = value => value === null ? null : id(value);
// Preserve the legacy read-only directory source while owning connection hygiene
// at this wrapper boundary. A failed one-shot isolation SET or read-only BEGIN
// has an uncertain server outcome, so neither release nor cleanup SQL is safe.
function safeReadPool(pool) {
  return new Proxy(pool, {get(target, key) {
    if (key === 'getConnection') return async () => {
      const conn = await target.getConnection(); let discarded = false;
      const destroy = () => {if (!discarded) {discarded = true; try {conn.destroy();} catch {}}};
      return new Proxy(conn, {get(connection, name) {
        if (name === 'destroy') return destroy;
        if (name === 'release') return () => {if (!discarded) connection.release();};
        if (name === 'query') return async (...args) => {
          if (discarded) throw fail('ASSIGNMENT_UNAVAILABLE');
          try {return await connection.query(...args);} catch (error) {
            if (/^(?:SET TRANSACTION ISOLATION LEVEL (?:READ COMMITTED|REPEATABLE READ)|START TRANSACTION READ ONLY)$/.test(args[0])) destroy();
            throw error;
          }
        };
        if (name === 'rollback') return async () => {if (!discarded) return connection.rollback();};
        const value = Reflect.get(connection, name, connection);
        return typeof value === 'function' ? value.bind(connection) : value;
      }});
    };
    const value = Reflect.get(target, key, target);
    return typeof value === 'function' ? value.bind(target) : value;
  }});
}
function readinessState(raw) {
  // Exact values only; presence, strings and environment variables are not gates.
  const checks = {
    writerProtocol: raw?.writerProtocol === 1,
    auditSchema: raw?.auditSchema === 1,
    accessPolicy: raw?.accessPolicy === 1,
    engineValidated: raw?.engineValidated === true,
    phase1SingleChild: raw?.phase1SingleChild === true,
    allAssignmentWritersCoordinated: raw?.allAssignmentWritersCoordinated === true,
    chatCohortReady: raw?.chatCohortReady === true,
    legacyBillingCompatible: raw?.legacyBillingCompatible === true,
    nativeOnboardingCompatible: raw?.nativeOnboardingCompatible === true,
    callsCompatible: raw?.callsCompatible === true,
    schemaValidated: raw?.schemaValidated === true,
    currentBaselineValidated: raw?.currentBaselineValidated === true
  };
  return {checks, enabled: Object.values(checks).every(value => value === true)};
}
// Single joined statement binds the CURRENT child/owner/head/epoch/mapping.
// No names, account metadata, contacts, messages or historical transcript data.
function tupleSql(size, lock) {
  return `SELECT CAST(cp.id AS CHAR) AS childId, CAST(cp.user_id AS CHAR) AS parentId,
    CAST(cp.assigned_therapist_id AS CHAR) AS therapistId,
    (SELECT COUNT(*) FROM client_profiles siblings WHERE siblings.user_id = cp.user_id) AS ownedChildCount,
    CAST(p.id AS CHAR) AS ownerId, p.user_type AS ownerRole,
    p.status AS ownerStatus, p.is_verified AS ownerVerified,
    CAST(h.child_id AS CHAR) AS headChildId, h.epoch_id AS headEpochId,
    e.id AS epochId, CAST(e.child_id AS CHAR) AS epochChildId,
    CAST(e.parent_id AS CHAR) AS epochParentId, CAST(e.therapist_id AS CHAR) AS epochTherapistId,
    e.archived_at AS archivedAt, m.epoch_id AS mappingEpochId,
    CAST(m.conversation_id AS CHAR) AS conversationId,
    CAST(v.id AS CHAR) AS mappedConversationId, v.is_active AS conversationActive
    FROM client_profiles cp
    LEFT JOIN users p ON p.id = cp.user_id
    LEFT JOIN aa_chat_assignment_heads h ON h.child_id = cp.id
    LEFT JOIN aa_chat_assignment_epochs e ON e.id = h.epoch_id
    LEFT JOIN aa_child_chat_conversations m ON m.epoch_id = e.id
    LEFT JOIN conversations v ON v.id = m.conversation_id
    WHERE cp.id IN (${Array(size).fill('?').join(',')}) ORDER BY cp.id${lock ? ' FOR UPDATE' : ''}`;
}
function validateTuple(row) {
  const childId = id(row.childId), parentId = id(row.parentId), therapistId = nullableId(row.therapistId);
  if (![1, '1'].includes(row.ownedChildCount) || id(row.ownerId) !== parentId || row.ownerRole !== 'parent' || row.ownerStatus !== 'active' || ![1, '1'].includes(row.ownerVerified) ||
      id(row.headChildId) !== childId || typeof row.epochId !== 'string' || !UUID.test(row.epochId) || row.headEpochId !== row.epochId ||
      id(row.epochChildId) !== childId || id(row.epochParentId) !== parentId ||
      nullableId(row.epochTherapistId) !== therapistId || row.archivedAt !== null) throw fail('ASSIGNMENT_COHORT_NOT_READY');
  if (therapistId === null) {
    if (row.mappingEpochId !== null || row.conversationId !== null || row.mappedConversationId !== null || row.conversationActive !== null) throw fail('ASSIGNMENT_COHORT_NOT_READY');
  } else if (row.mappingEpochId !== row.epochId || id(row.conversationId) !== id(row.mappedConversationId) || ![1, '1'].includes(row.conversationActive)) throw fail('ASSIGNMENT_COHORT_NOT_READY');
  return {childId, parentId, therapistId, epochId:row.epochId, conversationId:row.conversationId};
}
function createAssignmentApi({pool, auth, readiness, assertCohortReady, guardTherapistAssignment,
  readAssignmentEpoch, rotateAssignmentEpoch} = {}) {
  if (!pool || typeof pool.getConnection !== 'function' || typeof auth?.authorizeTherapistRegistration !== 'function' ||
      [readiness, assertCohortReady, guardTherapistAssignment, readAssignmentEpoch, rotateAssignmentEpoch].some(fn => typeof fn !== 'function')) throw new TypeError('ASSIGNMENT_API_DEPENDENCIES_REQUIRED');
  const readPool = safeReadPool(pool);
  const directory = createDirectory({pool:readPool, auth});
  async function authorize(claims, db, lock = false) {
    const actor = await auth.authorizeTherapistRegistration(claims, db, lock);
    if (!ROLES.has(actor?.user_type)) throw fail('ADMIN_REQUIRED', 403);
    return actor;
  }
  async function ready() {
    const raw = await readiness();
    return {raw, ...readinessState(raw)};
  }
  async function tuples(conn, children, lock = false) {
    if (!children.length) return [];
    const ids = children.map(child => id(child.id));
    const [rows] = await conn.query(tupleSql(ids.length, lock), ids);
    if (!Array.isArray(rows) || rows.length !== ids.length || new Set(rows.map(row => row.childId)).size !== ids.length) throw fail('ASSIGNMENT_CHANGED', 409);
    return children.map(child => {
      const row = rows.find(candidate => candidate.childId === child.id);
      // A different current assignment must NEVER be paired with old directory
      // labels or mode. Return a refresh error, not an updated epoch on stale data.
      if (!row || nullableId(row.therapistId) !== child.assignedTherapistId) throw fail('ASSIGNMENT_CHANGED', 409);
      return validateTuple(row);
    });
  }
  async function cohort(conn, scope) {
    // The reviewed adapter must verify closure of the old+new therapist/family
    // cohort, billing eligibility and legacy exclusion on THIS transaction.
    if (await assertCohortReady(conn, scope) !== true) throw fail('ASSIGNMENT_COHORT_NOT_READY');
  }
  async function list(claims, query = {}) {
    parseQuery(query); // same bounded independent pagination/search contract
    const result = await directory(claims, query);
    let conn, started = false, discard = false;
    try {
      conn = await readPool.getConnection();
      await conn.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED');
      await conn.query('START TRANSACTION READ ONLY'); started = true;
      await authorize(claims, conn, false);
      const before = await tuples(conn, result.children);
      for (const scope of before) await cohort(conn, {...scope, targetTherapistId:null, operation:'read'});
      const availability = await ready();
      // READ COMMITTED detects a change while a cohort adapter was inspecting
      // prerequisites. The client still must send the expected epoch on POST.
      const after = await tuples(conn, result.children);
      if (JSON.stringify(before) !== JSON.stringify(after)) throw fail('ASSIGNMENT_CHANGED', 409);
      await authorize(claims, conn, false);
      try {await conn.rollback();} catch (error) {
        discard = true; try {conn.destroy();} catch {} throw error;
      } finally {started = false;}
      const finished = conn; conn = null; finished.release();
      await authorize(claims, pool, false); // fresh, outside the read transaction
      return {...result, children:result.children.map((child, index) => ({...child, assignmentEpochId:after[index].epochId})),
        readiness:availability.checks, writeAvailability:{enabled:availability.enabled, reason:availability.enabled ? null : PENDING}};
    } catch (error) {
      if (started && conn) try {await conn.rollback();} catch {discard = true; try {conn.destroy();} catch {}}
      throw error;
    } finally {if (conn && !discard) conn.release();}
  }
  const write = createAssignmentWriter({pool, authorize, readAssignmentEpoch, rotateAssignmentEpoch,
    // Phase 1 intentionally keeps the original single-child scalar projection.
    // An unrelated future-v2 flag cannot opt this endpoint into sibling writes.
    readiness:async () => {const status = await ready(); if (!status.enabled) throw fail('ASSIGNMENT_SAFETY_PENDING'); return {...status.raw,familyMetadataV2:false};},
    guardTherapistAssignment:async (conn, request, transactionToken) => {
      const result = await guardTherapistAssignment(conn, request, transactionToken);
      const [scope] = await tuples(conn, [{id:request.childId, assignedTherapistId:result.currentTherapistId}], true);
      if (scope.parentId !== result.parentUserId) throw fail('ASSIGNMENT_CHANGED', 409);
      if (scope.epochId !== request.expectedEpochId || scope.therapistId !== request.expectedTherapistId) throw fail('ASSIGNMENT_CHANGED', 409);
      await cohort(conn, {...scope, targetTherapistId:request.therapistId, operation:'write'});
      return result;
    }});
  async function assign(claims, body) {
    const request = input(body);
    // New route requires an actual bootstrapped UUID, never null or implicit
    // bootstrap. It cannot make the old endpoint's less strict contract writable.
    try {id(request.childId); id(request.therapistId); nullableId(request.expectedTherapistId);} catch {throw fail('INVALID_ASSIGNMENT', 400);}
    if (!UUID.test(request.expectedEpochId)) throw fail('INVALID_ASSIGNMENT', 400);
    return write(claims, request);
  }
  return Object.freeze({list, assign});
}
module.exports = {createAssignmentApi, readinessState};
