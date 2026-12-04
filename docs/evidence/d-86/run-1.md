# D-86 Run 1: sign-in with MyAuth, built on the demonstration branch

**Date:** 4 Dec 2026. **Branch:** `demo/myauth-staging`, from `main` at `f53e711`. It is never merged, and no pull request is opened from it (D-86 point 1.1).

**Rule of this run:** the integration was written from MyAuth's public documents only: `https://auth.nomiauth.com/guide.md`, `https://auth.nomiauth.com/v1/openapi.json`, and what they point to on the live server (both discovery documents and the JWKS, read on 4 Dec 2026). MyAuth's source and its other documents were not read. Every question the guide left open is in [the guide-gap list](#the-guide-gap-list), with what was decided.

Nothing was deployed, pushed to a host, registered in MyAuth or created on staging.

## What was built

| Commit         | What                                                                                                                                                                  |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `contract:` ×2 | `auth.myauth.start` and `auth.myauth.callback` in `ROUTES` (57 → 59). The start route can answer `503 dependency_unavailable`.                                        |
| `feat(ops)`    | `create-test-account` (point 11), the audit action `operator.create_test_account`, and `auth.sign_in`'s details widened for MyAuth (`method: "myauth"`, its reasons). |
| `feat`         | The flow cookie, the MyAuth client (`packages/auth/src/myauth`), the shared hand-over, the two handlers, the settings and production guard, and the workspace's link. |
| `feat(hosts)`  | The `idp` network, the one firewall rule, the fixed host entry, the second edge router, the `host.ts` guard and the two `myauth-*` commands.                          |
| `docs`         | D-86 itself, cherry-picked from `docs-d-86-myauth-staging` so the branch stands alone.                                                                                |

No migration was added. `db:check` is green with migrations up to `0019`. No dependency was added: the client uses `jose` 6.2.17, already pinned.

## Tests

| File                                                                                                                      | What it shows                                                                                                                                                                                                                            | Result |
| ------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| `tests/unit/contracts/routes.test.ts`, `openapi.test.ts`                                                                  | 59 routes; the two are public GETs that answer a page; the callback reads `code`, `state` and `iss`, or `error`                                                                                                                          | pass   |
| `tests/unit/auth/myauth-flow.test.ts`                                                                                     | Cookie name and attributes, deletion, 600 s, and refusal of an altered, unsigned, foreign-key or foreign-label cookie                                                                                                                    | pass   |
| `tests/unit/auth/myauth-client.test.ts`                                                                                   | Discovery with strict issuer; the authorize URL; `client_secret_basic`; PKCE; every ID-token refusal; UserInfo; a code used twice                                                                                                        | pass   |
| `tests/unit/auth/myauth-handover.test.ts`                                                                                 | `internalAdapter.createSession` pinned (Better Auth 1.7.19); both paths share one `handOver`                                                                                                                                             | pass   |
| `tests/unit/api/myauth-settings.test.ts`                                                                                  | Off when the issuer is empty; refused on production's address with the issuer set; settings and secret file validated                                                                                                                    | pass   |
| `tests/unit/hosts/myauth-demo.test.ts`                                                                                    | Staging-only guard; `myauth-secret`, `myauth-off`; the one firewall rule; the second router with its access log off                                                                                                                      | pass   |
| `tests/unit/web/myauth-link.test.ts`, `router.test.ts`, `tests/unit/api/web-shell.test.ts`                                | The link only with the API's marker; the callback ends on `/`, a page                                                                                                                                                                    | pass   |
| `tests/integration/auth/myauth.test.ts` (20)                                                                              | Every refusal of point 1 of the task (below); the flow cookie deleted on every answer; the throttle; account-state parity with the password step; the hand-over; point 11's fresh-TOTP demonstration; 404 without the issuer; the marker | pass   |
| `tests/integration/ops/create-test-account.test.ts`                                                                       | Refusals (host, domain, exists, secret flag); one transaction; `recovery_pending` behind an `mfa` link in a 0600 file; no membership                                                                                                     | pass   |
| `tests/browser/myauth.test.ts` (Chromium)                                                                                 | The link; the return as a cross-site top-level GET lands on MyKey's page, then MyKey's TOTP step, then the overview; a refused return shows the generic text                                                                             | pass   |
| `tests/integration/hosts/compose.test.ts`                                                                                 | `mk-idp` not internal, only `api` on it, the host entry, the three settings empty by default                                                                                                                                             | pass   |
| Existing: `auth/sign-in`, `race`, `storage`, `sessions`, `routes`, `reset`, `api/routes-mounted`, `audit/*`, `ops/output` | The password path after the hand-over moved, and the audit lists                                                                                                                                                                         | pass   |

The callback refusals in `myauth.test.ts`, each with no session, the generic page, the deleting `Set-Cookie` and the reason in the audit row only: a wrong `state`; no flow cookie, or a forged one; a wrong `nonce`; a code for another PKCE verifier; an ID token from another issuer, for another audience, with a bad signature, or past its expiry; a wrong or missing callback `iss`; Deny at MyAuth; a valid sign-in whose `sub` is not the linked one; UserInfo naming another person; a token endpoint that is down; a code replayed with its cookie.

The flow cookie is also deleted on a throttled callback, on a closed gate (503) and on a request the pipeline refuses (400).

Traefik: the dynamic file was loaded by the pinned image (3.7.17) on the workstation. The router `myauth-callback@file` showed `accessLogs: false` and priority 70; the first router's is 34.

`pnpm run check` is green. The unit suite: three tests (`tests/unit/registry/registry.test.ts` ×2, `tests/unit/hosts/ops-jobs.test.ts` ×1) failed once under the full suite's load on the workstation. They pass alone, with or without this branch's changes.

CI by hand (`gh workflow run ci --ref demo/myauth-staging`): see [CI](#ci).

## The guide-gap list

Each entry is a question the guide did not answer, or answered vaguely or in a way that had to be guessed. Each one is a defect of MyAuth's guide.

1. **Where the sign-in's values live.**
   - Step 1 says "keep them on your server, tied to the browser by a short-lived cookie".
   - It does not say whether a signed cookie that holds state, nonce and verifier, with no server state, is acceptable.
   - _Decided:_ D-86's signed cookie: HMAC, `__Host-`, HttpOnly, Lax, 600 s, deleted on every callback answer.
2. **UserInfo when only `sub` is needed.**
   - Step 6 is in the list of steps "you must not skip", but its stated purpose is `name` and `email`.
   - It does not say whether a client with scope `openid` alone must still call it, or what UserInfo answers for that scope.
   - _Decided:_ call it, and require a 200 JSON answer whose `sub` equals the ID token's. It costs one more request to the same address.
3. **`client_secret_basic` encoding.**
   - The guide says `base64(client_id:client_secret)`. RFC 6749 §2.3.1 form-encodes each part first.
   - The guide does not say which MyAuth expects, or which characters a client id or secret can contain.
   - _Decided:_ the guide's literal form. MyKey refuses a client id with a colon or a space.
   - If the real secret holds a character that form-encoding changes, the first sign-in will show it as a `provider` refusal.
4. **The token endpoint's answer.**
   - The members are not documented (`id_token`, `access_token`, `token_type`, `expires_in`, `scope`?).
   - _Decided:_ require `id_token` and `access_token` as strings, and ignore the rest.
5. **ID-token claims beyond the five checks.**
   - Which claims are always present (`iat`, `auth_time`, `azp`, `sid`, `at_hash`, a `typ` header)?
   - Must `at_hash` be checked?
   - _Decided:_ the guide's checks only, plus a non-empty `sub`. `at_hash` is not checked.
6. **`aud` as an array.**
   - The guide says "`aud` equal to your `client_id`". Access tokens can carry arrays.
   - _Decided:_ accept a string equal to the client id, or an array containing it with `azp` equal to it (OpenID Connect Core 3.1.3.7).
7. **Clock tolerance** on `exp` and `iat` is not stated. _Decided:_ 60 s.
8. **Caching, and key rotation.**
   - Nothing is said on how long discovery and the JWKS may be cached, or what to do with an unknown `kid`. The JWKS held 10 keys on 4 Dec, and discovery answers `Cache-Control: max-age=15`.
   - _Decided:_ discovery is reused for 10 minutes. The JWKS is fetched through `jose`'s remote set: cached 10 minutes, fetched again for an unknown `kid` at most every 30 s.
9. **Endpoints on another host.**
   - The guide says to take every endpoint from discovery, but not whether they always share the issuer's host. D-86's firewall allows one address.
   - _Decided:_ refuse a discovery document that names an endpoint off the issuer's origin.
10. **The error callback.**
    - "With `error`": does it also carry `iss` (RFC 9207 says it should) and `state`?
    - _Decided:_ the callback checks `state`, then `iss`, then `error`. An error without `iss` is refused as `issuer` rather than `denied`, which makes no difference to the person.
11. **How an operator learns a person's `sub` before their first sign-in.**
    - This is the defect that matters most for the demonstration.
    - The admin API's `User` has an `id` (a UUID). Neither the guide nor the OpenAPI document says whether it is the ID token's `sub`; the OpenAPI document never mentions `sub`.
    - _Decided:_ the code does not guess. The deployment step below sets the link to the admin API's user `id` and lets the first sign-in decide.
    - If they differ, the callback refuses with `subject`, and the demonstration stops until the guide answers.
12. **Timeouts and slowness of MyAuth** are not stated. _Decided:_ 5 s per call.
13. **Why `SameSite=Lax`.**
    - Step 7 recommends Lax for the application's own cookie without the reason.
    - An application whose cookie is Strict, as MyKey's is (D-27), does not get it back on the return from MyAuth, and needs a same-site step.
    - _Decided:_ D-86 point 10.5's page.
14. **`nonce` is missing from discovery's `claims_supported`,** although the guide says the ID token carries it. _Decided:_ require it, as the guide says.
15. **The PKCE verifier and `state`/`nonce` formats** (length, characters) are not stated. _Decided:_ 32 random bytes, base64url (43 characters), within RFC 7636's 43 to 128.
16. **What MyAuth answers for a wrong `code_verifier` or `redirect_uri`.**
    - The guide names `invalid_grant` for a used or expired code only.
    - _Decided:_ any answer other than 200 is a `provider` refusal.
17. **The OAuth endpoints' own rate limits** are mentioned ("have their own limits") but not given. _Decided:_ nothing special: a 429 is a `provider` refusal, and MyKey's own throttle stays in front.
18. **"Use a maintained OpenID Connect client library."**
    - The guide recommends one and names `openid-client` 6.
    - _Decided:_ `jose` only, as the task asked (no new dependency). Every step of the guide's list is written out and tested one by one.

## What D-86 left to interpretation

The owner accepted 1, 5 and 16 on 4 Dec 2026: the throttle counts every callback; `enrollment_pending` goes to enrolment, as in the password step; and the callback's GET writes rows, protected by `state`.

1. **Throttle (point 10.1).**
   - Every callback is admitted against the source's `src:password` budget, before MyAuth is asked. The budget is shared with the password step (five a minute) and counts successes too, as the password step does.
   - No account counter is used: the callback has no account until MyAuth answers.
2. **"Every answer deletes the cookie" (point 6).**
   - The deletion is added for the callback's path in the app's outermost step, so it also holds for answers the handler never sees: a closed gate, a limit, a malformed query.
   - Those answers are the JSON envelope, not the page.
3. **The start route when MyAuth cannot be read** answers `503 dependency_unavailable` and sets no cookie. D-86 said nothing about it; this is a second `contract:` commit.
4. **The failure page answers 403.** A 400 would collide with `malformed_request` in the contract.
5. **"A disabled or not yet enrolled account is refused exactly as the password step refuses it."**
   - The password step refuses `disabled` and `recovery_pending`, and admits `enrollment_pending` to enrolment. The MyAuth path does exactly the same, and a test compares the two state by state.
   - If "not yet enrolled" was meant to be refused by MyAuth too, that would differ from the password step: please say.
6. **The link setting's format:** `MYKEY_MYAUTH_LINK=<MyKey account id>:<MyAuth sub>`.
7. **Audit reasons.** `auth.sign_in` gains, for the MyAuth path only: `flow`, `state`, `issuer`, `denied`, `provider`, `token`, `nonce`, `userinfo`, `subject`, `internal`.
   - A refusal before the link is known is written with an anonymous actor.
   - A password sign-in's details are unchanged: tested.
8. **The session's address** is the source the API trusts (the edge's `X-Forwarded-For`). The user agent is cut at 512 characters.
9. **A fourth guard.** On this branch, `host.ts` refuses `push`, `apply`, `deploy`, `image`, `up`, `env` and the two `myauth-*` commands for any host but staging.
10. **How the sign-in page knows MyAuth is configured.** The workspace is one static build for every host, so the API adds `<meta name="mykey-myauth" content="enabled">` to the index only when the issuer is set.
11. **The edge** reads its file once (`watch=false`). A label on the `edge` service makes `up` recreate it with the second router, and again at the way back.
12. **The way back needs two steps D-86 did not name** (below):
    - `up` from `main`, which takes `api` off `mk-idp` and drops the second router;
    - `myauth-off` from this branch, since `main`'s `host.ts` does not know the MyAuth settings.
13. **UserInfo** (gap 2) and the **same-origin endpoints** (gap 9) are checks beyond D-86 point 8's list.
14. **The API's request log** writes the route pattern, never the URL, so it was already code-free; nothing changed there.
15. **The handler context** gained the request's headers, for the two MyAuth routes only.
16. **The callback is a GET that changes rows.**
    - Since Run 7.9, no GET of `ROUTES` may change a row (`tests/integration/browser-security/origin.test.ts`). The callback must break that rule: OpenID Connect returns the browser by a GET, and D-86 has it make the session, write the audit row and count in the throttle.
    - A foreign site can therefore cause one audit row and one throttle count by sending a browser to the callback. It cannot cause a session: the flow cookie's `state` must match.
    - The origin test names both routes as having no handler where the issuer is unset. `myauth.test.ts` proves what the configured callback changes.

## The Run 11 deployment (not run; with the owner)

The order matters. The API refuses to start with the issuer set and the secret or link missing. The test account is made only once `host-v0.86.0` runs, so the old API never reads its audit action. The settings come last, with one `up`.

1. **Build `host-v0.86.0`** on the clean clone, one heavy job at a time. It is not published as a GitHub release (point 1.2).

   ```sh
   cd ~/mykey-release/src && git fetch origin && git checkout --detach origin/demo/myauth-staging && pnpm install --frozen-lockfile && node infra/release/build.ts --version 0.86.0 --out ~/mykey-release/host-v0.86.0
   ```

2. **Push the host files and apply the firewall,** from this branch's checkout. `confirm` runs from a new terminal within the revert window.

   ```sh
   node scripts/host.ts staging push
   MSYS_NO_PATHCONV=1 node scripts/host.ts staging apply firewall
   node scripts/host.ts staging confirm
   ```

3. **Deploy,** with MyAuth still off: the three settings are empty.

   ```sh
   MSYS_NO_PATHCONV=1 node scripts/host.ts staging deploy --release C:/Users/<you>/mykey-release/host-v0.86.0
   ```

4. **The test account.**
   - The command prints the account id and the path of the link's file.
   - The owner opens the link in their own browser, sets the password and enrolls the authenticator.
   - Then the owner shreds the file.

   ```sh
   MSYS_NO_PATHCONV=1 node scripts/host.ts staging ops create-test-account --email <name>@example.test
   shred -u <the printed path>
   ```

5. **In MyAuth (the owner).**
   - Register a `web` client: redirect URI `https://mykey-staging.nomikey.com/v1/auth/myauth/callback`, scope `openid`.
   - No new person is created (owner, 4 Dec 2026). The link uses MyAuth's existing user `mykey-trial`, whose `sub` is `10ebead6-2ebe-46e8-88d5-edbf05a3c238`.
   - Keep the client id. The secret goes only to step 6.

6. **The client secret,** pasted by the owner. The prompt does not echo, and the secret travels only on stdin.

   ```sh
   read -rs -p "MyAuth client secret: " S && echo && printf '%s\n' "$S" | MSYS_NO_PATHCONV=1 node.exe scripts/host.ts staging myauth-secret; unset S
   ```

7. **The three settings, then `up`.**
   - `up` recreates `api` with them, and `edge` with the second router.
   - The gate record is not touched.

   ```sh
   MSYS_NO_PATHCONV=1 node scripts/host.ts staging env MYKEY_MYAUTH_ISSUER https://auth.nomiauth.com/api/auth
   MSYS_NO_PATHCONV=1 node scripts/host.ts staging env MYKEY_MYAUTH_CLIENT_ID <client id>
   MSYS_NO_PATHCONV=1 node scripts/host.ts staging env MYKEY_MYAUTH_LINK <account id from step 4>:10ebead6-2ebe-46e8-88d5-edbf05a3c238
   node scripts/host.ts staging up
   ```

8. **Checks.**
   - `pnpm run test:staging tests/staging/boundary.staging.test.ts`: `mk-idp` reaches MyAuth's address on 443 and nothing else.
   - Then every staging file once, with the account present (point 11).
   - The owner signs in with MyAuth in their own browser, then MyKey's TOTP.
   - After 10 minutes, the owner regenerates recovery codes on `/account`; the step-up is asked first.

## The way back (point 9, not run)

1. **Deploy `host-v0.10.0`:**

   ```sh
   MSYS_NO_PATHCONV=1 node scripts/host.ts staging deploy --release C:/Users/<you>/mykey-release/host-v0.10.0
   ```

2. **From a `main` checkout,** push and apply. `up` takes `api` off `mk-idp` and recreates the edge without the second router.

   ```sh
   node scripts/host.ts staging push
   MSYS_NO_PATHCONV=1 node scripts/host.ts staging apply firewall
   node scripts/host.ts staging confirm
   node scripts/host.ts staging up
   ```

3. **From this branch's checkout,** remove what is left: the secret file is shredded, the three settings are removed, and `mk-idp` is removed.

   ```sh
   node scripts/host.ts staging myauth-off
   ```

4. **The test account signs in the old way,** with password and TOTP, on `host-v0.10.0`, in the owner's browser.
5. **Then block it.** The link's file is shredded unused, and the account stays `recovery_pending`.

   ```sh
   MSYS_NO_PATHCONV=1 node scripts/host.ts staging ops reset-account --email <name>@example.test --kind mfa
   shred -u <the printed path>
   ```

6. **In MyAuth (the owner):** `POST /v1/clients/<client id>/disable`. Disable, not delete.

## CI

Run by hand on the branch (`gh workflow run ci --ref demo/myauth-staging`).

1. **[47351003752](https://github.com/Virabyan99/mykey/actions/runs/47351003752)** on `3a6a956`.
   - Green: `check` (with the unit tests), `secret-scan`, `integration (1)` and `browser`.
   - **Red: `integration (2)`.** One test, `origin.test.ts`: "no GET of ROUTES changes a row" expected a handler on `auth.myauth.start`, which answers 404 with the issuer unset. Fixed in the next commit (interpretation 16).
   - **Red: `scans`, not caused by this branch,** which changes no lock file, image or Dockerfile. The findings are new upstream advisories that `main` will meet on its next scan:
     - `cross-spawn` 7.0.6 in the lock files: CVE-2026-137199 (Critical) and CVE-2026-137198 (High), command and argument injection on Windows;
     - OpenSSL CVE-2026-107494 and CVE-2026-124709, and BusyBox CVE-2026-140044 (High), in the pinned runtime images.
   - They are for `main` to review: entries in `.trivyignore`/`.trivyignore.images`, or moved pins. This branch is never merged, so it changes neither.
2. **[47354589663](https://github.com/Virabyan99/mykey/actions/runs/47354589663)** on `de9f8a2`.
   - Green: `check`, `secret-scan`, `integration (1)` and `integration (2)`.
   - `browser` is green on its second attempt. The first failed in `tests/browser/access.test.ts` ("an expired session"), which this branch does not touch: the "Create secret" button was detached during a click. It passed on run 47351003752.
   - `scans` is still red, from the same upstream advisories as above.
