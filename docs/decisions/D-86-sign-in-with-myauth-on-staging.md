# D-86 — Sign-in with MyAuth, on staging only

**Date:** 2026-12-04

**Status:** DECIDED (owner, 4 Dec 2026: "approved"). The agent drafted it, and it holds the owner's answers of 4 Dec 2026 to the questions the agent found in the code. When it was decided, nothing in it was built, configured or registered.

## Context

MyAuth is the owner's own OAuth 2.0 / OpenID Connect provider, live at `https://auth.nomiauth.com` (issuer `https://auth.nomiauth.com/api/auth`, guide `https://auth.nomiauth.com/guide.md`). As a demonstration, MyKey **staging** gets an optional way to sign in with MyAuth instead of a password. MyKey's own second factor stays.

Production (`mykey.nomikey.com`) is not touched by anything here. Gate F is decided again at W-2 (20 Dec 2026) on production's use (D-74, D-85); this record does not change that.

What MyAuth's guide and discovery document say about a web client (read on 4 Dec 2026):

- every endpoint is on `auth.nomiauth.com`: authorize, token, JWKS, UserInfo;
- `response_type=code`, `response_mode=query`, PKCE with `S256` only (a request without it is refused);
- a web client authenticates at the token endpoint with `client_secret_basic`;
- ID tokens are signed `ES256`, live 900 seconds, and carry the `nonce` sent;
- an authorization code works once, for at most 600 seconds;
- the callback carries `iss` (RFC 9207), which must equal the issuer;
- redirect URIs are absolute `https:` URLs, compared character for character, no wildcard;
- a web client's scope must contain `openid` and may add only `profile` and `email`;
- `sub` is permanent, random, never reused and never an e-mail address;
- a client can be disabled (`POST /v1/clients/{id}/disable`) and enabled again; nothing is revoked by it.

## Decision

1. **Staging only.** Off unless configured: with the MyAuth issuer setting empty, nothing changes. It is never part of a release promoted to production. Three guards make that more than a rule of process:
   1. **The code lives on one demonstration branch that is never merged into `main`.**
      - That branch holds all of the demonstration's code: the integration, the host files of point 4, and the operator command `create-test-account` (point 11).
      - It may be pushed to GitHub so that CI runs on it. CI never runs on a plain push, so it runs by hand (`gh workflow run ci --ref <branch>`).
      - No pull request is opened from it, so there is nothing to merge.
      - This record goes into `main` by a documents-only pull request, and the code does not.
   2. **Its release has a version that production's line never uses: `host-v0.86.0`.**
      - `deploy` orders releases by their last migration (D-57), never by version, so the number orders nothing.
      - D-85 keeps `host-v0.10.x` for production's fixes.
      - The release is built in the clean clone and is not published as a GitHub release.
   3. **The API refuses to start with the issuer set when `MYKEY_BASE_URL` is production's address** (`https://mykey.nomikey.com`).

2. **No migration.**
   - The link from a MyAuth `sub` to one MyKey account is a single operator setting on the staging host. It holds one pair: MyAuth `sub` ↔ MyKey account id.
   - The operator places it. That is the explicit operator action that links the two.

3. **Two API routes**, in `ROUTES`, added on the demonstration branch by a `contract: …` commit as D-15 requires:

   | Id                     | Method and path                | What it does                                                                                         |
   | ---------------------- | ------------------------------ | ---------------------------------------------------------------------------------------------------- |
   | `auth.myauth.start`    | `GET /v1/auth/myauth/start`    | Sets the flow cookie (point 6) and redirects to MyAuth's authorize endpoint. Keeps no server state.  |
   | `auth.myauth.callback` | `GET /v1/auth/myauth/callback` | Checks the return, makes the session (point 5), and ends on a page of MyKey's own origin (point 10). |
   - Both exist only when the issuer setting is not empty. Otherwise they answer `404`, as an unknown path does.
   - **The callback URI registered in MyAuth** is `https://mykey-staging.nomikey.com/v1/auth/myauth/callback` (owner, 4 Dec 2026).
     - The edge sends every path of that name to the API: its one router is `Host(...)` with no path rule (`infra/compose/host/traefik-dynamic.yml`).
     - On 4 Dec 2026 that path answered the API's own `404` envelope on `host-v0.10.0`.
   - The path is not `/v1/auth/callback/<x>`. That is Better Auth's own `GET /callback/:id`, which is denied and must keep answering `404` (`NATIVE_DENIED`, `packages/auth/src/routes.ts`).

4. **One way out for the API container, as narrow as it can be made.**
   - **A dedicated network:** `idp` (bridge `mk-idp`, `10.78.5.0/28`), whose only member is `api`. It is not `internal`, which is why it can lead out at all.
   - **One firewall rule:** from `mk-idp` to `147.135.112.27`, TCP 443, and nothing else.
     - No address set, no name in `egress-names.conf`, no DNS: the resolver's port 53 stays closed to `mk-idp`.
     - Every other packet from `mk-idp` meets the chain's `policy drop`.
   - **A fixed host entry** in the container instead of a lookup: `auth.nomiauth.com → 147.135.112.27` (Compose `extra_hosts`).
   - **TLS as usual:** the API verifies MyAuth's certificate against the public certificate authorities and the name `auth.nomiauth.com`. There is no pinning and no exception.
   - **On staging only.** The network, the rule and the entry exist only on the demonstration branch. They reach staging only, by `host.ts staging push` and `apply`, and they are removed at the way back (point 9).
   - **If MyAuth's address changes,** the sign-in fails closed until the rule and the entry are changed together.
   - **This is the first way out of the host for the API process, and the owner approves it knowing that.**
     - That process holds the key rings (`/run/mykey/keys`: cookies, session lookup, the seed encryption of every authenticator, the verifiers) and the runtime's OpenBao identity.
     - Since D-21 it has had no route out at all: "`api`, `provisioner` and `postgres` sit on internal bridges only and have no route out", and "no container ever gets a general port 53 or 443".
     - After this decision, a taken-over API process on staging can send what it holds to one address, `147.135.112.27:443`. That address is MyAuth's server, which the owner runs.
     - Nothing else changes: `provisioner`, `postgres` and `openbao` keep their networks, and production keeps D-21 unchanged.

5. **The hand-over to MyKey's own sign-in.** A successful MyAuth sign-in makes the session the password step makes.
   - **The session row is made by a supported Better Auth server API, never by a database write:**
     - the function is `(await auth.$context).internalAdapter.createSession(userId, false, { ipAddress, userAgent })`, the function Better Auth's own `signInEmail` calls to make its session (better-auth 1.7.19, `dist/api/routes/sign-in.mjs`);
     - it writes through the configured adapter, MyKey's protected adapter, so the token is stored as a verifier, as for every session;
     - the request's address and user agent are passed in, so the session list describes the client (FR-1.06);
     - a unit test pins the call, so an upgrade of Better Auth that changes it fails.
   - **The second half is shared, one function called by both paths:**
     - lock the account state, which must be `enrollment_pending` or `active`;
     - bind the session to the current auth epoch, phase `password_verified`, last activity now;
     - write the audit event `auth.sign_in`;
     - write the cookie with the existing `sessionCookie`.

     It is moved out of `signInWithPassword` (`packages/auth/src/sign-in.ts`) unchanged. The password path keeps its own check that the epochs did not move during the password check. The MyAuth path has no "before", so it binds to the epochs read under the lock.

   - **The audit marker:** `auth.sign_in`'s details gain an optional `method: "myauth"`.
     - A password sign-in writes the same details as today, byte for byte.
     - The audit list is a closed list in code (`packages/audit/src/events.ts`); the database holds no check on it, so no migration is needed.
   - **MyKey's own TOTP step then runs unchanged.** The fresh-TOTP rules (FR-1.02, FR-1.05, `human_fresh_totp`) stay as they are. MyAuth takes the place of the password only, never of the second factor.

6. **The flow cookie.**
   - **Name and attributes:** `__Host-mykey-myauth-flow`, `Secure`, `HttpOnly`, `SameSite=Lax`, `Path=/`, `Max-Age=600` (MyAuth's own limit for a sign-in).
   - **What it holds:** the `state`, the `nonce` and the PKCE verifier of one sign-in.
   - **It is signed** with the current key of the existing `cookie` ring, under its own label `mykey:myauth-flow:v1`. No new ring is needed.
   - **It is used once.** Every answer of the callback deletes it with `Set-Cookie: __Host-mykey-myauth-flow=; Max-Age=0` and the same attributes. That holds on success and on every failure:
     - a missing, unsigned or expired cookie;
     - a bad `state`, `iss` or `nonce`;
     - a code MyAuth refuses;
     - an unknown `sub`;
     - an account state or epoch that refuses;
     - a callback the throttle refuses;
     - an internal error.

     A test asserts the deleting `Set-Cookie` on each of these answers. Replaying the same cookie also fails at MyAuth, because a code works once.

   - **Why a cookie of its own:** MyKey's session cookie is `SameSite=Strict` (D-27, FR-1.02), so the browser does not send it on the return from MyAuth. A `Lax` cookie is sent on that top-level `GET`.

7. **The client secret** is a file under MyKey's secret directory on the staging host, `/etc/mykey/secrets/api/myauth-client-secret`. The API reads it as `/run/mykey/secrets/myauth-client-secret`.
   - It reaches the host on standard input, as every host secret does.
   - No variable names it, so the compose secret check is not touched.
   - The other settings are ordinary ones in `/etc/mykey/host.env`, passed to `api` by the branch's compose file:
     - `MYKEY_MYAUTH_ISSUER`;
     - `MYKEY_MYAUTH_CLIENT_ID`;
     - `MYKEY_MYAUTH_LINK` (the one pair).

8. **Scope `openid` only.** The account is found by `sub`, never by e-mail. The API checks:
   - that the discovery document's issuer equals the setting;
   - the ID token's `ES256` signature, against the key its `kid` names in the JWKS;
   - its `iss`, its `aud` (the client id), its `exp` and its `nonce`;
   - the callback's `iss` and `state`.

   It sends PKCE `S256` and authenticates with `client_secret_basic`.

9. **The way back: three steps, no restore** (owner, 4 Dec 2026).
   1. Deploy `host-v0.10.0` to staging.
   2. `host.ts staging push` from `main`. That puts back the compose file, without `idp` and the host entry, and the edge's file and firewall files of `main`.
   3. `host.ts staging apply` the firewall again, which drops the rule.

   Then, in this order:
   1. Remove the `mk-idp` network, the three settings from `host.env`, and the client secret file (shredded).
   2. **The test account signs in the old way, with password and TOTP,** on `host-v0.10.0`. That proves the demonstration left it, and MyKey's own sign-in, working. The owner does it in their own browser.
   3. **Only then is the test account blocked:** `ops reset-account --email <its address> --kind mfa`. The link's file is shredded unused, and the account stays `recovery_pending` (point 11).
   4. Disable, not delete, the MyKey client in MyAuth.

10. **The smaller points**, on the owner's leanings of 4 Dec 2026:
    1. **Throttling.** A failed callback (bad or missing flow cookie, bad `state`, bad token, an unknown `sub`) counts against the source in the existing sign-in throttle (FR-1.07, Run 3.3), five a minute. A callback over the limit is refused before MyAuth is called.
    2. **The start route** only sets the flow cookie and redirects. It makes no session row and writes no audit row.
    3. **The callback's protection** is the flow cookie:
       - its `state` must equal the callback's `state`;
       - its `nonce` must equal the ID token's;
       - its PKCE verifier must redeem the code.

       This is the protection FR-1.76 asks for a state change that comes from another site. A top-level `GET` carries no `Origin`, so the `Origin` rule does not apply to this route; AC-1.34's test is not weakened by it.

    4. **The code stays out of the edge's access log.**
       - A second router on staging, ``Host(...) && Path(`/v1/auth/myauth/callback`)``, has `observability.accessLogs: false`. Traefik 3.7 has this option per router; the pin is 3.7.17.
       - The callback also answers `Referrer-Policy: no-referrer`.
       - The API writes no request URL to its own log.
    5. **The `Strict` session cookie after the return from another site.** The callback sets the session cookie and answers a small page of MyKey's own origin, not a redirect.
       - The page sends the browser on to the workspace with `<meta http-equiv="refresh" content="0; url=/">` and a link, and no script (the policy is `default-src 'none'`).
       - That navigation starts on MyKey's own page, so the browser sends the `Strict` cookie, and the workspace shows the TOTP step.
       - A failed callback answers the same kind of page, with one generic text and no reason; the reason goes to the audit row only.
       - A browser test shows both.
    6. **What a change in MyAuth does to a MyKey session (a known limit).**
       - Disabling the person or the client in MyAuth stops the next MyAuth sign-in only. A MyKey session already made lives out its 30 minutes idle or 12 hours absolute.
       - Removing the link setting has the same effect.
       - To end a session at once, the operator runs `reset-account` on the account.

11. **The test account.**
    - **The staging owner cannot be used without breaking staging's tests.**
      - A path for it exists without new code: `ops reset-account --email owner@mykey-staging.invalid --kind mfa`. The owner opens the link and sets the password and the authenticator in their own browser, as in Run 8.8.
      - But 27 of staging's 36 test files, the consumer rehearsal among them, sign in as that owner with the password and seed in workstation custody. After the owner's reset, those are stale and every one of the 27 fails.
      - `reestablishStagingOwner` gives the account back to the tests with another `mfa` reset, which ends the owner's password and authenticator.
      - Three test files (`identity`, `drill`, `redrill`) reset that owner themselves.
      - So the demonstration and staging's tests could not share it. It is also the owner of staging's organization, with every right in it.
    - **A staging-only operator command, `create-test-account --email <address>`,** on the same demonstration branch as the integration (point 1), never merged into `main`.
      - **What it refuses:**
        - any host but staging;
        - an address whose domain does not end in `.test`;
        - an address that exists.
      - **What it does, in one transaction as `maintenance`, with rights it already has (migration `0004`):**
        - writes the user;
        - writes a credential account whose password is 32 random bytes, hashed and never kept or shown;
        - writes the account state `enrollment_pending`;
        - writes the audit row `operator.create_test_account` (a new action of the closed list, ids only).
      - **Then the link:** it calls the existing `initiateReset` (`packages/auth/src/operator/reset.ts`) with kind `mfa`. The link goes to a file under `~/.mykey/out/` and only the path is printed, as `reset-account` does.
      - **What the owner does:** opens the link, sets the password and enrolls the authenticator in their own browser. No secret passes through an agent.
      - **No membership, and none is needed for the fresh-TOTP demonstration** (owner, 4 Dec 2026).
        - Two actions need a fresh TOTP and belong to the account, not to an organization:
          - `POST /v1/auth/recovery/regenerate`;
          - `POST /v1/auth/change-password`.
        - Each answers `403 fresh_verification_required` when the session's last TOTP verification is more than 600 s old (`docs/auth-route-contract.md`). Each wants an `active` account and an `mfa_complete` session, and no organization.
        - The workspace serves them on `/account`, a page outside any organization (`WEB_ROUTES`).
        - So the account is a member of no organization. Staging's owner organization is never used, and no throwaway organization is made.
      - **What the demonstration shows,** after a MyAuth sign-in:
        1. Before MyKey's TOTP step, the session reaches nothing: it is `password_verified`, and every product route answers `mfa_incomplete`.
        2. MyKey's TOTP step completes the sign-in.
        3. More than 600 s after that step, recovery-code regeneration on `/account` asks for a TOTP code (the step-up) before it runs.

        The same three steps are an integration test on the branch, with the session's verification set 601 s back in the test database instead of a wait, as `tests/integration/auth/fresh.test.ts` does today. That test shows the MyAuth session is held to the fresh-TOTP rule exactly as a password session is.

      - **At the way back** (point 9), the account signs in once the old way, with password and TOTP, on `host-v0.10.0`. Only then does `ops reset-account --kind mfa` block it (`recovery_pending`), with its link shredded unused. The row stays, as every account row does.
    - **The plan proves that the account breaks nothing:** every staging file runs once with it present.

## Rejected alternative

**A link table** (`sub` ↔ account id in PostgreSQL). It would allow more than one link and survive in a backup pair.

It needs a migration, and a migration makes the way back a restore of staging (D-57: `deploy` refuses a release whose last migration is older than the host's).

Storing the link as a Better Auth `account` row with another `provider_id` is rejected for the same reason. Migration `0003` holds a check that `provider_id` is `credential` and the OAuth token columns are empty (D-19), so it too needs a migration.

## What it costs

- **A route out of the host for the process that holds the key rings and the OpenBao identity,** to one address, on staging (point 4).
- **Staging is off the production line while the demonstration runs.**
  - A staging result taken then is not a result for production's release.
  - A `host-v0.10.x` fix for production (D-85) is tried on staging only after the way back.
  - The demonstration must therefore be over, and staging back, before W-2's work and before staging's seal certificate is replaced (by 17 Dec 2026).
- **It departs, on staging, from four earlier rules:**
  - D-19 and Doc 06 §4.3: no social sign-in;
  - D-21: no route out from `api`;
  - FR-1.01 and D-27: the operator creates the owner account only;
  - FR-1.02: password plus TOTP is the only sign-in. Here it becomes MyAuth plus TOTP, or password plus TOTP.

## What it does not change

- Production, its releases and its hosts' files.
- The second factor, the session lifetimes (FR-1.06), the throttle of password and factor attempts (FR-1.07), the operator reset (FR-1.04).
- Migrations: none is added.
- `main`'s route list (57 routes) and `main`'s firewall.

## Amends

On staging only, while the demonstration runs:

- D-19 (no social sign-in);
- D-21 (no route out from `api`);
- D-27 and FR-1.01 (only the owner's account is created);
- Doc 06 §4.3 ("social plugins disabled").

D-15's route list grows only on the demonstration branch, by a `contract:` commit. Nothing in Doc 04 is amended for production.
