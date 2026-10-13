# Automatic pending verification and pending-account recovery

Local candidate against backend `3b89dfa0df667425decc50a02f2136cfe3ceecbe`, 2026-10-13. Publication requires separate approval.

## State and API contract

- Normal active/verified login keeps its JWT/user/onboarding contract. Unknown users, wrong passwords, disabled/suspended users and ineligible unverified users receive generic invalid credentials.
- Only an inactive, unverified, local, incomplete parent can resume verification. Login first compares the supplied password, then locks and rechecks both the password and account state.
- Eligible login returns HTTP403 with `success:false`, `code:EMAIL_VERIFICATION_REQUIRED`, `requiresVerification:true`, normalized `email`, a message, `verificationDelivery` (`sent`, `existing`, `throttled`, `unavailable`) and `retryAfterSeconds`. It returns no token, user profile or session.
- An existing usable verification code is retained. A missing, expired, exhausted or consumed code can be replaced within the existing 60-second/five-per-hour delivery limits. Mail-provider acceptance is not proof of inbox delivery.
- Repeat signup never creates a second row, replaces the password or activates an existing account. A correct existing local password receives a `requiresLogin:true` continuation. Other callers retain the generic response and no account-existence disclosure.

## Forgotten password while pending

The ordinary `/forgot-password` request can issue a separate `pending_password_reset` challenge to an eligible pending parent. The public success response and reset form payload stay unchanged. Unknown/ineligible unverified accounts get the same generic response without a challenge.

The challenge uses cryptographic OTP generation, HMAC storage, independent purpose, 15-minute expiry, five verification attempts, single use, 60-second resend cooldown and five issues per hour. Credential binding is a domain-separated HMAC, not a duplicate password hash. Challenge issuance, consumption and state changes use the existing user row lock and transaction.

`/reset-password` excludes every unverified account from the legacy reset path. Successful pending reset replaces only the password, consumes its reset proof and invalidates any outstanding email-verification proof atomically. The account remains inactive/unverified; no token, trial or session is issued. The user then logs in with the recovered password and completes a separate verification proof. Successful verification consumes its proof and invalidates outstanding pending-reset proof before activation/final-password replacement. Concurrent reset/activation cannot both consume the old proofs.

## Preservation and limits

No schema, configuration, credential, dependency, AuthContext, Google/Facebook, protected route or session-version migration is included. Verified-account password recovery retains the deployed legacy table flow. Its pre-existing Math.random OTP/plaintext storage and lack of the new attempt/cooldown controls remain a separate security issue; this candidate is not a full authentication-security remediation.

Both changed backend runtime files must be installed together. No state cleanup is required. Once new challenges are issued, retain their state and prefer an approved forward repair over restoring legacy handlers. Never restore the pre-verification-repair verifier.

Tests use synthetic users and mocked SQL/mail, not live accounts or real email. The test fixture models row-lock serialization and rollback but is not a live MySQL integration test.
