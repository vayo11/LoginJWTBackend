# Parent registration location

## Scope and compatibility

This feature adds location to the initial email/password parent-account creation
form only. `/api/auth/register` still creates `user_type = parent` and role 3.
Therapist registration, social authentication, clinical profiles, subscription
logic, and existing location endpoints are unchanged.

No SQL migration is required. The existing `users.metadata` JSON field stores a
canonical `location` object. Email verification preserves that object. The
existing quick-profile `JSON_MERGE_PATCH` updates preserve it as well. This
conclusion is based on the recovered code and isolated tests, not a production
schema inspection or a real registration.

Older app clients may omit `location`; a supplied location must pass all
validation. The new web form requires it. On unverified-account retries, location is updated only after bcrypt confirms
the supplied password matches the original account password. Otherwise the
existing generic resend-only response is retained and location is untouched.
Other metadata is preserved. Verified accounts are never changed by this route.
Account-location editing after verification is outside this change.
The retry uses `JSON_SET` to atomically replace only `$.location`, parsing the
bound value with `JSON_EXTRACT`. This removes obsolete nested location fields
and retains an explicitly cleared pin as JSON null. A recursive merge-patch is
not used for this replacement. Tests model both operations' different semantics;
they are isolated mocks, not a real MySQL execution.
The write also requires `is_verified = 0`, protecting an account that becomes
verified between the original read and the password check.

## Public geographic API

`GET /api/auth/locations/countries`

Response fields: `success`, `data`, `count`, `version`, `source`.
Each country has `code`, `name`, `levels` (`key`, `label`, `codeLength`), and
`source` with publisher, title, URL, attribution, source dates, and license.
The registration form exposes the selected country's source and license links.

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

## Registration request

```json
{
  "correo": "parent@example.test",
  "usuario": "Example parent",
  "clave": "example-password",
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
responses, or public Redis catalogs. Registration and verification error paths
do not return or log SQL/exception objects containing location parameters.

The UI must clear all child levels and any selected pin when country changes,
and clear descendant levels when a parent changes. Cancel or ignore stale
catalog requests. The map is optional; exact written address remains required.

## Redis and immutable fallback

The feature reuses the existing exported `config/redis.js` client. It does not
replace credentials, change connection settings/listeners, close the shared
connection, flush keys, or alter legacy catalogs. No URL is logged or returned.
Without a configured URL, the feature uses the packaged catalog instead of
connecting to node-redis's implicit localhost default.

Public collections are cached under
`autismoamigo:locations:v1:<snapshot-sha256-prefix>:<collection>`, with a one-day
TTL. Entries include the snapshot version and must exactly match the immutable
packaged collection. Missing or corrupted entries are replaced. A version/hash
change creates a new namespace and lets old keys expire.

Reads and writes time out after 1.5 seconds. Concurrent requests for a collection
share one operation; immutable responses are memoized for 30 seconds. Any cache
failure opens a 60-second cache cooldown across collections. The original shared
Redis connection's own lifecycle is untouched. `source` reports the backing
source at the most recent refresh (`redis` or `catalog`), including during that
30-second memoization window. No addresses, pins, emails, identifiers, clinical
data, or registration payloads enter this cache.

## Verification

Run `node --test test/*.test.js` from the backend directory. Tests stub Redis,
MySQL, email, storage, OAuth, and JWT dependencies. They do not start the app or
connect to production. The packaged catalog tests cover every leaf's complete
ancestry and every parent list, as well as the documented entity counts.

Production persistence, real email delivery, and real Redis behavior are not
verified by these tests. A real production registration must not be used as a
smoke test without separate authorization and a privacy-safe test-account plan.

## Production overlay and rollback

The sanitized GitHub recovery has an intentional Redis configuration difference:
it expects `REDIS_URL`. The current Azure deployment uses its existing configured
client. Until secure environment provisioning is separately authorized, deploy
only these runtime feature files with a verified non-cleaning overlay:

1. `services/locationCatalog.js`
2. `controllers/location.controller.js`
3. `data/location-catalog.json` and its data license notice
4. `controllers/auth.controller.js`
5. `routes/auth.routes.js`

New modules/data must be present before the updated controller/routes activate.
Preserve production `config/redis.js`, all other config files, `server.js`,
`package.json`, `package-lock.json`, environment settings, and all unrelated
application files. No new dependency is needed. Do not assume a sparse ZipDeploy
preserves omitted files; verify its deletion semantics or use a non-cleaning
mechanism. Capture exact original file hashes and rollback copies first.

Safe checks after an authorized rollout are `/health`, the new public catalog
routes for all three countries, existing catalog routes, CORS from the parent
frontend, and the public frontend form. A cache hit may appear only after the
30-second memory memo expires. Roll back the prior controller/routes before
removing newly added files. No database rollback is needed for the additive JSON
field, and old clients ignore it.

Dataset provenance, source dates, attribution, and distribution terms are in
the catalog and the accompanying notice. The snapshot date does not imply that
every country's official source was updated on that date.
