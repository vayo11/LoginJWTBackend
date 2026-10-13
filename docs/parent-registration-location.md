# Parent onboarding location

## Scope and compatibility

Location belongs on page 1 of the existing two-page, authenticated
`QuickProfile` form at `/quick-profile`, after signup/login. The public
`Crear cuenta` form no longer collects location. Page 2 and the existing
child, therapy, subscription, and role behavior are unchanged.

No SQL migration is required. The existing `users.metadata` JSON field stores
the parent's canonical `location`; it does not belong to `client_profiles`.
The authenticated user ID is the only owner key. Browser-supplied user or child
IDs never select the owner. Existing child selection remains scoped by
`client_profiles.user_id = req.user.id`.

The new web page requires a complete location. Older mobile clients may omit
`location` from `/quick-profile`; omission preserves any existing location.
A supplied value, including explicit null, must pass complete validation before
any connection or write. No role claims or authentication format are changed.
Temporary and full JWTs use the same existing `authenticate` middleware.

### Authenticated save

`POST /api/auth/quick-profile` accepts the existing profile request with an
optional top-level `location` object. It verifies the owning database row has
`user_type = 'parent'`, locking that row within the existing transaction before
writing. The normal parent name/contact metadata update and canonical location
replacement occur in one statement:

```sql
UPDATE users
SET name = ?,
    metadata = JSON_SET(
      JSON_MERGE_PATCH(COALESCE(metadata, '{}'), ?),
      '$.location', JSON_EXTRACT(?, '$')
    )
WHERE id = ? AND user_type = 'parent'
```

Only the location subtree is replaced; unrelated metadata survives. Obsolete
nested fields are removed, and a cleared optional pin remains JSON null.
Parent location and the existing child/profile/subscription changes commit or
roll back together. Invalid location returns the catalog's safe 400 error;
a missing/non-parent owner returns 403 `PARENT_PROFILE_REQUIRED`. SQL errors
and rollback failures are sanitized so they cannot expose an address or child
data in logs or HTTP responses. A failed rollback discards the connection rather
than returning a potentially open transaction to the shared pool. Location is not
added to JWTs, therapy-service
requests, or the final profile-success response.

### Authenticated prefill

`GET /api/auth/profile-location` requires the same bearer token. It selects only
`JSON_EXTRACT(metadata, '$.location')` for the authenticated database parent and
returns `{"success":true,"location":null}` when nothing is saved, or that
canonical location object when present. It never returns full user metadata,
child data, or another account's location; query/body IDs have no effect.
`Cache-Control: private, no-store` applies, including error responses.

Saved values are revalidated against the packaged catalog, with names derived
on the server and unknown fields discarded. A malformed or no-longer-valid
saved value returns 409 `SAVED_LOCATION_INVALID` and an instruction to select
location again; it is not erased. Missing/non-parent owners return 403. Bad or
missing authenticated IDs return 401 before database access.

The frontend can prefill an earlier saved signup/onboarding location. Unsaved
page-1/page-2 changes remain component state while moving Back/Forward; this API
does not create a persisted partial draft. Abandoning or refreshing before the
final successful submit does not save the location. No localStorage health or
address draft is needed.

### Legacy signup compatibility

`/api/auth/register` still accepts optional location for older callers. Public
signup no longer sends it. Existing signup validation, `parent`/role-3 account
creation, verification, and password-proven unverified-account retry protection
are unchanged. A retry atomically replaces only `$.location` with `JSON_SET`
and `JSON_EXTRACT`, guarded by `is_verified = 0`; other metadata survives.
Verified accounts are never changed by that route. Email verification preserves
location metadata. No general account-location editing endpoint is introduced.

These ownership and SQL conclusions are based on recovered source and isolated
tests. They are not a production schema inspection or a real profile write.

## Public geographic API

`GET /api/auth/locations/countries`

Response fields: `success`, `data`, `count`, `version`, `source`.
Each country has `code`, `name`, `levels` (`key`, `label`, `codeLength`), and
`source` with publisher, title, URL, attribution, source dates, and license.
The onboarding form exposes the selected country's source and license links.

`GET /api/auth/locations/:countryCode/levels/:level?parentCode=...`

- `countryCode`: `PE`, `CO`, or `CL`
- `level`: ordinal `1`, `2`, or `3`
- Level 1 has no parent. Higher levels require the preceding level's exact code.
- Every returned item has numeric `level`, string `code`, `name`, and
  `parentCode`. Optional `kind` preserves the official source's entity type.
- Codes are strings; leading zeros must not be removed.
- Peru: department / province / district
- Colombia: department or capital district / municipality, district, or the
  source's municipality-level equivalent; no fabricated province layer
- Chile: region / province / commune
- Errors return `success: false`, a Spanish `message`, `code`, and `field`.
- Responses carry `Cache-Control: public, max-age=3600` and contain no user data.

`GET /api/auth/locations/:countryCode/catalog` offers the entire normalized
country dataset as machine-readable JSON with source provenance, attribution,
license, and transformation notes. It is public master geography only. The
country's `source.catalogPath` is relative to `/api/auth`; clients can link
`${AUTH_API}${source.catalogPath}`. This provides the derivative dataset offer
required by the geographic data's open-data terms. Express's existing JSON ETag
behavior and the public cache header apply.

The legacy `/paises`, `/:paisId/departamentos`, and
`/:departamentoId/provincias` routes and Redis keys are not changed.

## Location request shape

Add `location` to the existing authenticated quick-profile body. Other required
parent and child fields retain their existing contract and are omitted below.

```json
{
  "location": {
    "countryCode": "PE",
    "levels": [{ "code": "15" }, { "code": "1501" }, { "code": "150101" }],
    "addressLine": "Example street 123",
    "coordinates": { "latitude": -12.046374, "longitude": -77.042793 }
  }
}
```

The server derives country names and administrative names from the packaged
catalog, checks every parent-child relationship, normalizes whitespace, and
requires an address of 5–240 characters. Unicode control characters are rejected.
Optional coordinates must be a finite numeric pair within latitude ±90 and
longitude ±180; they are rounded to six decimal places. A missing/null coordinate
pair is stored as null. The backend does not geocode, assert that the pin lies
inside the selected administrative boundary, or prove address deliverability.

Stored metadata includes `schemaVersion`, `catalogVersion`, `countryCode`,
`countryName`, canonical `levels` (`key`, `code`, `name`), `addressLine`, and
`coordinates`. Extra caller-supplied names or fields are discarded. Location is
not placed in JWTs, outgoing verification emails, successful registration
responses, or public Redis catalogs. Onboarding, registration, and verification
error paths do not return or log SQL/exception objects containing location
parameters.

The UI must clear all child levels and any selected pin when country changes,
and clear descendant levels when a parent changes. Cancel or ignore stale
catalog requests. The map is optional; exact written address remains required.

## Redis and immutable fallback

The feature uses a dedicated TLS Redis cluster connection configured only by
`LOCATION_REDIS_HOST`, `LOCATION_REDIS_PASSWORD`, and optional
`LOCATION_REDIS_PORT` (default 10000). It never imports the legacy
`config/redis.js` client on this default path, changes its lifecycle, or accesses
notification/legacy keys. Missing or invalid scoped settings preserve the
packaged fallback. No credential-bearing URL is needed. See the
[Azure Redis operating guide](location-redis-azure.md) for the exact setting
contract, bounded connection lifecycle, secure handoff, and rollback.

Public collections are cached under
`autismoamigo:locations:v1:<snapshot-sha256-prefix>:<collection>`, with a one-day
TTL. Entries include the snapshot version and must exactly match the immutable
packaged collection. Missing or corrupted entries are replaced. A version/hash
change creates a new namespace and lets old keys expire.

Catalog operations have an outer 1.5-second timeout; the dedicated provider
bounds each Redis GET/SET to 1.2 seconds. Concurrent requests for a collection
share one operation; immutable responses are memoized for 30 seconds. Any cache
failure opens a 60-second cache cooldown across collections. The dedicated
provider separately bounds cluster startup and recovery. The original shared
Redis connection's own lifecycle is untouched. `source` reports the backing
source at the most recent refresh (`redis` or `catalog`), including during that
30-second memoization window. No addresses, pins, emails, identifiers, clinical
data, or registration payloads enter this cache.

## Verification

Run `node --test test/*.test.js` from the backend directory. Tests stub Redis,
MySQL, email, storage, OAuth, and JWT dependencies. They do not start the app or
connect to production. The packaged catalog tests cover every leaf's complete
ancestry and every parent list, as well as the documented entity counts.

The onboarding tests additionally cover all three country hierarchies, absent
legacy location, subtree replacement/null pins, owner-role enforcement, missing
and hostile IDs, save/read round trips, existing-location prefill, safe errors,
rollback after a later child failure, and unchanged therapist metadata merging.
They model MySQL JSON functions and transaction rollback, rather than executing
against an actual MySQL server. Frontend two-page interaction tests are separate.

Production persistence, real email delivery, and real Redis behavior are not
verified by these tests. A real production registration must not be used as a
smoke test without separate authorization and a privacy-safe test-account plan.

## Production overlay and rollback

The sanitized GitHub recovery has an intentional Redis configuration difference:
it expects `REDIS_URL`. The current Azure deployment uses its existing configured
client. Preserve that production configuration. A fresh feature installation needs
these runtime files with a verified non-cleaning overlay:

1. `services/locationCatalog.js` and `services/locationRedis.js`
2. `controllers/location.controller.js`
3. `data/location-catalog.json` and its data license notice
4. `controllers/auth.controller.js`
5. `routes/auth.routes.js`

For the onboarding correction on the existing R3 baseline, the only runtime
changes are `controllers/auth.controller.js` and `routes/auth.routes.js`.
Deploy the controller before the route if applying files individually; a single
verified non-cleaning overlay with an approved restart is preferred. All
location services, data, Redis modules, dependencies, and settings are unchanged.
Rollback both files to the exact R3 copies; do not clear or rewrite saved JSON.

For an installation already running the R2 location feature, the dedicated Azure
Redis amendment changes only `services/locationCatalog.js` and adds
`services/locationRedis.js`. Follow its operating guide rather than redeploying
unrelated files. The scoped secret setting requires a user-operated secure handoff.

New modules/data must be present before the updated controller/routes activate.
Preserve production `config/redis.js`, all other config files, `server.js`,
`package.json`, `package-lock.json`, environment settings, and all unrelated
application files. No new dependency is needed. Do not assume a sparse ZipDeploy
preserves omitted files; verify its deletion semantics or use a non-cleaning
mechanism. Capture exact original file hashes and rollback copies first.

Safe checks after an authorized rollout are `/health`, the new public catalog
routes for all three countries, existing catalog routes, CORS from the parent
frontend, the location-free public signup form, and authenticated onboarding.
An unauthenticated profile-location read must return 401; a valid synthetic
parent-token read should return only that account's saved location. An end-to-end
profile write still requires an explicitly authorized privacy-safe account. A cache hit may appear only after the
30-second memory memo expires. Roll back the prior controller/routes before
removing newly added files. No database rollback is needed for the additive JSON
field, and old clients ignore it.

Dataset provenance, source dates, attribution, and distribution terms are in
the catalog and the accompanying notice. The snapshot date does not imply that
every country's official source was updated on that date.
