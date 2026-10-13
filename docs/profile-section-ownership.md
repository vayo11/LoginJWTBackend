# Profile-section ownership guard

## Existing authorization contract

`POST /api/auth/profile-section` is the owner's profile editor. It follows the
existing `GET /api/auth/children` relationship: `client_profiles.user_id` must
match the authenticated JWT subject in `req.user.id`.

Evidence in the recovered source:

- `LoginJWTBackend/controllers/auth.controller.js`, `children`: filters
  `client_profiles` by `cp.user_id = req.user.id`.
- The parent frontend's `src/pages/ClientProfile.jsx` and
  `src/pages/ProfileSection.jsx` are the only recovered callers of
  `/profile-section`; both load profile data through `/children`.
- The backoffice therapist's `src/pages/Therapist/PatientDetail.jsx` uses
  `therapist-cliente-api`'s separate patient-detail endpoint, whose query is
  restricted by `assigned_therapist_id`. That page displays profile information;
  it does not call this owner editor.
- The backoffice admin pages use separate admin directory/assignment endpoints.
  No recovered admin or therapist caller of `/profile-section` was found.

A therapist assignment or admin role therefore does not bypass ownership on
this endpoint. Separate therapist/admin endpoints and permissions are unchanged.
This guard does not introduce account-status or user-type policy changes.

## Guard and transaction behavior

The controller validates the authenticated user ID, child ID, supported section
and object-shaped data before opening a SQL connection. It accepts positive safe
integer IDs and their canonical decimal string representations.

A parameterized locking query checks both the current child-owner relationship
and the continued existence of that owner account. The JWT supplies only the
caller identity; owner IDs, roles, child lists or assignments supplied in the
body or token cannot grant cross-owner access. A missing, deleted or foreign
child/account returns the same 404 response without exposing its existence.

The same connection and transaction hold the ownership lock through avatar,
objectives, communication, environment and clinical reads/writes, including
profile progress. Clinical writes remain atomic. Ownership cannot change between
the authorization read and a later profile read or update. This relies on the
existing MySQL tables supporting transactions and row locks, as the existing
quick-profile save already requires; the local mock suite does not verify the
live storage engine.

Therapy recalculation keeps its existing endpoint, payload and best-effort
semantics. It runs only after an authorized profile transaction commits, so a
failed or unauthorized save cannot trigger it. It intentionally runs outside the
row lock to avoid blocking the external service if that service accesses the
same row. Recalculation failure still returns successful profile-save status with
`recalculo: false`. This does not make the separate recalculation service an
authorized general-purpose API or audit its own access controls.

Failures roll back open transactions and release the connection. If rollback
fails, the uncertain connection is destroyed instead of returned to the pool.
A rejected transaction start also attempts cleanup. Database
exceptions are not returned to the caller or logged with child/SQL values.
No DDL, migration, dependency, Redis configuration, route, or secret change is
required.

## Verification

Run `node --test test/profile-section-ownership.test.js` for 70 isolated checks
of the actual registered route, actual JWT middleware and actual controller with
synthetic JWT/SQL/AI dependencies. Coverage includes all five authorized and
foreign-owner branches, malformed/negative IDs, missing authentication, body and
token role/owner forgery, missing/deleted owner or child, revoked ownership,
transaction boundaries, merge/alias compatibility, clinical rollback, failure
cleanup and recalculation behavior.

Run `node --test test/*.test.js` for the combined 158-test R4 baseline plus this
fix. These are local tests, not live database, account, network, therapy or
production end-to-end tests. No server was started and no real patient data was
read or changed. The fake SQL model asserts lock/transaction ordering, but does
not substitute for an authorized MySQL integration test.

The pinned mysql2 3.14.1 implementation supports destroying promise pool
connections: [promise wrapper](https://github.com/sidorares/node-mysql2/blob/v3.14.1/lib/promise/pool_connection.js)
and [pool connection](https://github.com/sidorares/node-mysql2/blob/v3.14.1/lib/base/pool_connection.js).
Its `release()` returns a connection to the pool; `destroy()` removes and closes it.
