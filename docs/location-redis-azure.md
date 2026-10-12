# Dedicated Azure Redis for geographic catalogs

## Configuration contract

This amendment is for Azure Managed Redis with the OSS cluster policy. It uses
the existing `redis` dependency (lockfile version 5.8.2); no dependency, identity,
role, cache resource, database migration, or network change is required by it.

Configure these settings on **LoginJWTBackend**, not on the frontend:

| Setting | Value / handling |
| --- | --- |
| `LOCATION_REDIS_HOST` | `autismoamigoredis.chilecentral.redis.azure.net` |
| `LOCATION_REDIS_PORT` | `10000` (optional; this is the default) |
| `LOCATION_REDIS_PASSWORD` | Existing Azure cache access key, entered only by the authorized user in the secure portal settings flow |

The hostname and port are public configuration. The password is a secret. There
is deliberately no credential URL or insecure TLS option. Do not copy secrets
into chat, source, commands, logs, screenshots, manifests, or test reports. Do
not alter `REDIS_URL`, `config/redis.js`, or the notification application's settings.
Incomplete settings use the packaged catalog. A configured hostname must have
the `.redis.azure.net` suffix; malformed settings fail safely to the same fallback.

### Secure user handoff

1. After the audited code release is authorized, open the existing Azure cache's
   access-key page and LoginJWTBackend's application settings using the approved
   account. Do not reveal or capture key values in assistant tools.
2. The user takes control, copies an existing cache key directly into the masked
   `LOCATION_REDIS_PASSWORD` setting, checks the hostname and port above, and
   submits/applies the change. Do not regenerate a key. Saving settings normally
   restarts the App Service; coordinate this with the code release.
3. After the user returns control, verify setting names/presence only, without
   retrieving values, and perform public smoke checks below.

This user action configures ongoing cache access. The access key itself can have
broader cache permissions than this application uses; isolation is enforced by
this provider's code and namespace, not by a newly created Azure ACL.

## Connection lifecycle and isolation

- `createCluster`, with auth and TLS in `defaults`, authenticates discovered
  shards as well as discovery. SNI uses the root hostname even if discovery
  returns shard IPs. Certificate verification stays enabled. Azure's advertised
  shard ports are used unchanged; do not remap all ports to 10000.
- Only this provider's sockets are owned/disposed. The old Redis client is not
  imported by the default geography provider and all 11 legacy master consumers
  retain their prior behavior.
- Only GET and SET-with-expiry are exposed, and only beneath
  `autismoamigo:locations:v1:<16-hex-snapshot-hash>:` for supported collections.
  SET permits a maximum 1 MiB public-catalog string and at most a one-day TTL.
  There is no scan, key deletion, flush, pub/sub, notification, session, user,
  address, pin, email, or clinical-data access through this facade. The library
  performs its own authentication, topology discovery and periodic PING keepalive;
  these do not read or mutate notification keys.
- Concurrent callers share one topology discovery. Readiness means `connect()`
  completed discovery and eager master connections. In node-redis 5.8.2,
  `cluster.isOpen` alone is not readiness; clusters have no `isReady` property.
- A caller waits at most 1 second for startup before taking the static fallback.
  Healthy discovery can continue in the background until a 7-second startup
  deadline retires it from use. TLS/connect timeout is 2 seconds; the temporary
  discovery socket has a 2.5-second timeout. Master sockets use a 10-second
  inactivity timeout to bound stalled TLS/authentication; a supported 5-second
  PING interval keeps healthy idle connections active. Only one keepalive PING
  waits for a response at a time.
- Per-socket automatic reconnect is disabled. GET/SET has a 1.2-second provider
  deadline. A failure immediately retires the cluster from use, closes ready
  owned nodes, and returns to fallback. Connecting nodes are closed after their
  public `connectPromise` settles under the socket timeout, avoiding a node-redis
  5.8.2 late-handshake leak. Raw operations are retained because topology changes
  can create additional nodes. Final cleanup captures any late nodes and handles
  a closed-first-master exception individually.
- A new cluster is permitted only after the retired cluster's connection and
  operation work drains **and** the 60-second cooldown has elapsed. No replacement
  overlaps an unresolved retired cluster. Retirement is immediate for callers;
  physical cleanup can take longer than the 7-second startup deadline while a
  pending handshake reaches its bounded socket timeout.
- Existing response coalescing, 30-second immutable memory cache, 60-second
  catalog failure cooldown, exact-content validation and packaged fallback remain
  unchanged. Queues reject offline commands and are limited to 32 per connection.

The provider emits no raw errors, credentials, or configuration. Its internal
status contains only a state name, and public API payloads are unchanged.
**Dependency caveat:** node-redis 5.8.2 attaches an internal `console.error`
listener to discovered nodes. This amendment does not monkeypatch global logging
or the vendor library. Standard DNS/TLS/auth errors may therefore still appear in
platform logs. Separate HOST/PASSWORD settings avoid credential-bearing URL
parse errors; access keys must never be included in caller-generated diagnostics.
Restrict log access and do not treat this wrapper as a global log-redaction layer.

## Minimal release, verification, and rollback

The already-published R2 location feature is the baseline. Only two runtime files
belong in this amendment's production overlay:

1. Add `services/locationRedis.js`.
2. Replace `services/locationCatalog.js` after the new module is present.

Use the frozen manifest's exact hashes and a verified non-cleaning mechanism.
Capture the current catalog-service hash and rollback copy immediately before
replacement. Preserve controllers, routes, data, all config, `server.js`, package
files, dependencies, and unrelated production files. Documentation, tests, and
`.env.example` are repository-only updates. Do not use a sparse deployment mode
that may delete omitted production files.

Safe smoke checks: `/health`; public country, level, and complete-country catalog
routes for PE/CO/CL; invalid hierarchy requests; frontend-origin CORS; expected
unauthorized response on a protected route. No registration, database connection,
key enumeration, notification operation, or real personal record is needed.

For Redis verification, use an uncached countries request with a harmless nonce
query parameter and no-store request headers. An initial miss returns
`source: catalog` while seeding Redis. After at least 31 seconds, a fresh response
should report `source: redis`. Slow initial discovery may require another refresh
after that; a failed attempt also observes the 60-second cooldown. Verify current
Date/ETag headers to exclude a stale proxy response. A 200 fallback does **not**
prove Redis is healthy. If fallback persists, report it and inspect only sanitized
DNS/TLS/error categories, without reading the secret. Never blindly change
credentials, ACLs, network rules, or the notification setup.

Rollback restores the R2 `services/locationCatalog.js` first and restarts through
the approved mechanism; it no longer loads the dedicated module. Remove the added
module only after the old import is restored. Scoped settings can remain unused
pending an authorized settings cleanup. No catalog key flushing or SQL rollback
is needed; namespace keys expire normally.

## Verification scope and references

Run `node --test test/*.test.js` without starting the server. The new provider
tests use synthetic data and mocked owned clusters; existing 38 location and
registration tests are retained. Independent audit also exercises pinned
node-redis 5.8.2 against synthetic local TLS discovery and shard servers, including
auth on discovered nodes, SNI, timeouts, recovery, and multi-shard disposal. These
tests do not establish live Azure credential validity or real registration behavior.

- [Pinned node-redis cluster configuration](https://github.com/redis/node-redis/blob/redis%405.8.2/docs/clustering.md)
- [Azure clustering policy](https://learn.microsoft.com/en-us/azure/redis/choose-clustering-policy)
- [Azure TLS configuration](https://learn.microsoft.com/en-us/azure/redis/tls-configuration)
