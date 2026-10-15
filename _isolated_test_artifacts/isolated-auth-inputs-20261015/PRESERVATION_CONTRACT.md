# Pending Auth preservation inputs: isolated transfer contract

These are frozen INPUT snapshots. The three preservation corrections below are not implemented by this transfer. No file in this bundle is an approved corrected postimage. Historical test counts inside original provenance manifests are not new validation results.

## Source identity

- Pending Auth: `auth-merged-recovery-candidate/backend`. The four required production inputs are identified in `BASELINES.json`. Do not substitute published Auth commit `330029d61b3563c7a00aca126859fa402da85b8b` for them.
- The three included `auth-automatic-resume/backend` files are comparison-only published-snapshot baselines. The older cloud-to-merged patch used a different intermediate preimage; it is intentionally not included as an apply instruction.
- Cross-service inputs: `auth-crossservice-compatibility-candidate`, retaining original manifests and relative layout.
- Frontend input: `auth-automatic-resume/frontend/recovered-source/src/components/AuthPage.jsx`. Its recorded published snapshot is `9ef5c0f5011db978115bdbffeab3d93bca8d3416`. The older navigation-hotfix manifest is not its current baseline.
- The two outside-tree fixture source files remain at their original relative paths because existing guard tests read them. Their inclusion is not an instruction to deploy either baseline.

## A. Isolation and preservation

Verify the transfer archive, exact member list and all hashes before edits. Work in a new isolated copy; retain frozen inputs and original manifests unchanged. Do not change production, deployment configuration, credentials or system trust. Preserve existing test guards and use synthetic fixtures. No node_modules, .env files, customer data, old TAP output, builds, workflow files or deployment files are included.

## B. Provider-capable password recovery

`resetPurpose` must preserve `pendingLocalParent` and existing local eligibility, and additionally allow active verified provider-tagged users with an already-valid supported bcrypt password. Null, empty, invalid or provider-only credentials stay excluded. Recheck under the existing lock at issue and consume; keep credential binding, single use, atomic password plus session-version update, and provider/status/role fields unchanged.

Test real bcrypt $2a$/$2b$/$2y$ credentials, login/reset/new login, negative eligibility, stale proof, metadata preservation and stale-session rejection.

## C. Reset UI validation

Replace the reset handler's length-only check with existing `validFinalPassword`, already used by signup and verification: at least 8 JavaScript code units, at most 72 UTF-8 bytes, and no NUL. Reuse its explanatory message; preserve request body, confirmation, steps, cancellation, navigation and ordinary login acceptance. No trimming or truncation.

Test ASCII 72/73, multibyte/emoji 72/>72, NUL, mismatch, invalid submission sending no request, unchanged ordinary login and pending resume.

The included focused frontend suites are `AuthPage.test.jsx`, `AutomaticVerificationResume.test.jsx`, `VerificationRepair.requests.test.jsx` and `VerificationRepair.scope.test.jsx`, plus their fixtures/setup. They mock AuthContext, HTTP and social widgets. The AuthContext import closure is supplied for resolution completeness, not permission to initialize real push/provider/network clients. This is not a standalone full App production-build bundle. Full App navigation tests require the established full frontend source. New reset and availability tests still need writing.

## D. Availability responses

Narrow database-read errors to safe generic 503 in Auth and the three REST consumer middleware. Invalid JWT, expiry, claims, user or epoch remains 401 and fail-closed. Preserve existing JSON shape and generic-message conventions; do not expose tokens, SQL or driver details. Cross-service `readCurrent` carries the safe status; the four direct therapist verifier handlers preserve it. Payment/external-call behavior remains unchanged, with no retry additions. Socket retry/backoff remains a proposal only.

Test 503 with no next/sign operation or client token removal, stale identity returning 401, and safe output.

## E. Required verification after corrections

Rerun impacted suites on Node 20 for Auth, terms and therapist, and Node 22 for activities/socket as applicable, plus bounded real-MySQL recovery cases. Frontend focused tests may use the verified Node 20 toolchain allowed by its existing engine declaration. Produce exact output hashes, diffs and fresh test results for independent final review. Source transfer alone proves no runtime or production behavior.

## Transfer usage

Use the accompanying safe extractor with the independently supplied archive SHA-256 and manifest SHA-256. It validates every entry and extracts into a new empty destination only. It never imports or executes application code. Preserve the top-level directory and original workspace-relative paths so cross-tree test references resolve. Installation and execution require the separate reviewed consumer instruction.

The four pending Auth files are prerequisites, not the complete final edit scope: the 503 correction also affects the three REST consumer middleware/readers and direct therapist verifier handlers identified above. The included integration runner is for disposable Docker/MySQL only and must never be pointed at production. Its existing fixture SQL and harness are frozen inputs, not permission to run them during transfer.
