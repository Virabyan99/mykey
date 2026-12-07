# D-86 Run 3: MyAuth on staging, the owner's sign-in, and the checks

**Date:** 7 Dec 2026 (times UTC). **Branch:** `demo/myauth-staging`. **Host:** staging only, on `host-v0.86.1` (`2c0c568ce6ee`). Production was not touched.

Run 1's steps 5 to 8, on the owner's word ("go on with steps 5 to 8"). Steps 5 and 6 are the owner's; no secret passed through an agent.

## Steps 5 to 7

| Step                     | Time              | Result                                                                                                                                                                                                                                            |
| ------------------------ | ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 5. MyAuth client (owner) | before 13:30      | A `web` client, `client_secret_basic`, redirect URI `https://mykey-staging.nomikey.com/v1/auth/myauth/callback`, scope `openid`; client id `fVJrMmUwxIielnjRvIenzRsuAqeUhCFs`. No new person: the link uses MyAuth's existing user `mykey-trial`. |
| 6. The secret (owner)    | 13:30:00          | `myauth-secret` from the owner's terminal, on stdin. On the host: `/etc/mykey/secrets/api/myauth-client-secret`, `1000:1000`, mode 400, 32 bytes, as the API's other secrets. Only its presence, owner, mode and size were read.                  |
| 7. Settings              | 13:32:32–13:32:57 | `MYKEY_MYAUTH_ISSUER=https://auth.nomiauth.com/api/auth`, `MYKEY_MYAUTH_CLIENT_ID`, `MYKEY_MYAUTH_LINK=f8c9f18f-86ee-4321-af41-0a05ecc34b3c:10ebead6-2ebe-46e8-88d5-edbf05a3c238`.                                                                |
| 7. `up`                  | 13:33:02–13:33:37 | `api` and `edge` recreated; the gate record untouched.                                                                                                                                                                                            |

## Step 8: the checks

**The routes, 13:33:47–13:35** (by `curl`, before the owner's sign-in):

- `GET /v1/auth/myauth/start` → `302` to `https://auth.nomiauth.com/api/auth/oauth2/authorize` with `response_type=code`, `client_id` (the registered one), `redirect_uri=https://mykey-staging.nomikey.com/v1/auth/myauth/callback`, `scope=openid`, `state` (43 characters), `nonce` (43), `code_challenge` (43), `code_challenge_method=S256`. Values of `state`, `nonce` and `code_challenge` not recorded.
- It sets `__Host-mykey-myauth-flow`: `Max-Age=600; Path=/; HttpOnly; Secure; SameSite=Lax`, and `Referrer-Policy: no-referrer`.
- `GET /v1/auth/myauth/callback` with no flow cookie → `403`, the generic page "Sign-in with MyAuth did not complete.", the cookie deleted (`Max-Age=0`), `no-referrer`. Audit: `auth.sign_in failure {"method":"myauth","reason":"flow"}` (13:33:59).
- `/sign-in` carries `<meta name="mykey-myauth" content="enabled">`.

**The owner's first sign-in (13:35:47) was the password form, not MyAuth:** `auth.sign_in success {}` (no `method`), `POST /v1/auth/sign-in/email`, then TOTP. It is recorded as what it was; the MyAuth sign-in followed.

**An egress recorder** ran from 13:39:15 to about 13:59: a transient unit on the host listed the API container's sockets from its own network namespace every 0.5 s and kept every peer outside the stack's networks (`10.78.0.0/16`). Control: the same listing showed the API's PostgreSQL connection (`10.78.2.2`). The host has no `conntrack` or `tcpdump`, and nothing was installed.

**The owner's MyAuth sign-in** (in a private window, as `mykey-trial`):

| Time     | Event                                                                                                                     |
| -------- | ------------------------------------------------------------------------------------------------------------------------- |
| 13:40:59 | `GET /v1/auth/myauth/start` → `302` (edge access log; the start has no query)                                             |
| 13:42:30 | `GET /v1/auth/myauth/callback` → `200`, MyKey's own page that sends the browser on (140 ms, the calls to MyAuth included) |
| 13:42:30 | audit `auth.sign_in success {"method":"myauth"}`, the test account                                                        |
| 13:42:50 | audit `auth.mfa_complete failure {"method":"totp","reason":"invalid"}` (a wrong code)                                     |
| 13:42:59 | audit `auth.mfa_complete success {"method":"totp"}`: MyKey's own second factor completes the sign-in                      |

- **The redirect chain, hosts and paths only:** `mykey-staging.nomikey.com/sign-in` → `/v1/auth/myauth/start` → `auth.nomiauth.com/api/auth/oauth2/authorize` → (MyAuth's own pages) → `mykey-staging.nomikey.com/v1/auth/myauth/callback` → `/` ("Enter your code") → `/v1/auth/totp/verify` → `/`.
- **The API's outbound connections, 13:39:15–13:58:50:** `147.135.112.27:443` only, established at 13:42:30–13:42:33; no other peer outside `10.78.0.0/16`.
- **Logs:** no code, `state` or `iss` value in the API's or the edge's log. The API writes the route pattern; the callback's router writes no access log.
- **The home page** then says that the account is a member of no organization: D-86 point 11 gives it none.

**The fresh-TOTP rule** (D-86 point 11, step 3), in the same window:

| Time     | Event                                                                                                                                                 |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| 13:56:52 | `POST /v1/auth/recovery/regenerate` → `403`; audit `auth.recovery_regenerate failure {"reason":"not_fresh"}`, 833 s after the TOTP step (rule: 600 s) |
| 13:57:28 | `POST /v1/auth/totp/step-up` → `200`; audit `auth.step_up success`                                                                                    |
| 13:57:48 | `POST /v1/auth/recovery/regenerate` → `200`; audit `auth.recovery_regenerate success`; the owner saw new codes                                        |

The MyAuth session is held to the fresh-TOTP rule exactly as a password session is.

## Every staging file, with MyAuth on and the account present

Session 11's 27 files, one at a time, after the owner's steps (none ran while the owner signed in). **26 green, `credential-drill` not.**

| File               | Green run         | Tests                              | Earlier runs this day                     |
| ------------------ | ----------------- | ---------------------------------- | ----------------------------------------- |
| boundary           | 15:33:38–15:49:04 | 12/12                              | 13:59 (9/12) and 15:11 (11/12): see below |
| api                | 14:04:35–14:07:09 | 12/12                              |                                           |
| identity           | 15:26:41–15:32:52 | 15/15                              | 14:07 (14/15): Docker off                 |
| status             | 14:12:51–14:13:14 | 3/3                                |                                           |
| privileges         | 14:13:14–14:13:34 | 1/1                                |                                           |
| secrets            | 14:13:35–14:14:05 | 4/4                                |                                           |
| export             | 14:14:05–14:19:19 | 3/3                                |                                           |
| machine            | 14:19:20–14:20:31 | 1/1                                |                                           |
| cli                | 14:20:31–14:23:01 | 2/2                                |                                           |
| workspace          | 14:23:01–14:24:10 | 1/1                                |                                           |
| archive            | 14:24:10–14:25:32 | 1/1                                |                                           |
| provisioning       | 14:25:32–14:28:43 | 5/5                                |                                           |
| audit              | 14:28:44–14:30:44 | 5/5                                |                                           |
| transport          | 14:30:44–14:31:40 | 10/10                              |                                           |
| token-sweep        | 14:31:41–14:32:27 | 1/1                                |                                           |
| sweep              | 14:32:28–14:36:32 | 10/10                              |                                           |
| credentials        | 14:36:32–14:37:16 | 1/1                                |                                           |
| reconcile          | 14:37:16–14:43:18 | 1/1                                |                                           |
| limits             | 14:43:18–14:43:48 | 2/2                                |                                           |
| backup             | 14:43:49–14:47:23 | 6/6                                |                                           |
| automation         | 14:47:24–14:49:03 | 2/2                                |                                           |
| runtime-credential | 14:49:03–14:53:41 | 3/3                                |                                           |
| deploy             | 15:49:52–15:59:05 | 1/1 (`0.86.1`, `0.10.0`, `0.86.1`) | 14:53 (0/1): the workstation's memory     |
| alerts             | 15:59:05–17:28:26 | 16/16                              |                                           |
| unseal             | 17:43:46–17:58:03 | 10/10                              | 17:28 (8/10): see below                   |
| probe              | 18:03:37–18:30:35 | 4/4                                |                                           |
| credential-drill   | none              | 0/1 three times                    | 17:58, 18:30, 18:35: see below            |

Not run, as in Session 11's pass: `drill`, `redrill`, `key-loss`, `kms-expiry`, `agent-experiment`, `agent-guide`, `agent-runner`, `backup-night`, `host-sys-call`.

**What went wrong on the way, none from the branch:**

1. **Docker was off** (stopped on 4 Dec to free memory). `boundary`'s outside port scans run `nmap` in a local container and `identity`'s canary sweep runs `pg_dump` in one: 3 and 1 tests red at 13:59 and 14:07. Docker was started at about 14:14 and both files were run again.
2. **The workstation ran out of memory at about 14:58.** Claude Code stopped the pass's driver; `deploy` ran on alone and its last step, the deploy forward to `0.86.1`, could not start (`0xC0000142`), which left staging on `host-v0.10.0`, open and serving, MyAuth off. `host-v0.86.1` was deployed again by hand at 15:00:39–15:03:45 (gate epoch 62; start route `302`, the sign-in page's marker, the API's DNS check all as before). The pass was finished on the owner's word in two parts: with Docker (`boundary`, `identity`), then without it (7.4 GB free).
3. **`boundary`, 15:11 (11/12): "runs its containers restricted"** listed a container `elegant_cartwright`: the host's minute heartbeat, a `postgres`-image container that checks a certificate with `openssl` and lives about 3 s (`docker.service`, 15:14:36, the same second as `mykey-heartbeat`). The test lists running containers at one instant. Green on the next run.
4. **`unseal`, 17:28 (8/10).** "KMS away while running" blocks the KMS for 420 s (`mykey-egress.sh block kms 420`), then waits for the probe's `kms_unreachable` to open and resolve. The probe still held the alert of the test before ("KMS away at start"), so the test recorded it as "opened after −80 s", saw it resolve 52 s after its own block began and went on, its block still in force. The two certificate tests then met the blocked KMS (`kmip locate` failed; OpenBao, restarted by the test, stayed sealed): staging answered `503` from 17:35:58 until the block lapsed at about 17:41:52, and was healthy again at 17:42:49 with no command. The pass was stopped at 17:38 and resumed once the probe held nothing (17:43:38). Green on the next run.
5. **`credential-drill`: no issuance caught in 15 attempts** (17:58, 18:30, 18:35). The trigger matched every create and froze OpenBao 0.94 to 3.5 ms after its request record, but each create's answer had already left: every credential has an accessor. The lookup that follows met the frozen OpenBao, so each token was revoked and the issuance answered `503 dependency_unavailable`; all 15 credentials are `revoked` and their operations `rejected`, and nothing is in review or unresolved. On 4 Dec the same file caught 1 of 15 attempts (run 2); D-78's run of 24 Nov caught the first, at 0.976 ms. The race is inside OpenBao, after the request has arrived; nothing of this branch is in it. It is the drill's own weakness on staging now, and it is not green here.

Every evidence file the staging runs rewrote was restored before this commit.

## The end of the demonstration

- **The client is disabled in MyAuth** (owner, 7 Dec 2026, before 19:38): "MyKey staging", `fVJrMmUwxIielnjRvIenzRsuAqeUhCFs`, disabled, not deleted, and it stays disabled. MyAuth's side is not visible from here; this is the owner's word.
- **Three further checks were planned and not done:** a MyAuth account that is not linked is refused; a MyAuth sign-in is refused after the client's disabling; an open MyKey session keeps working. Staging holds no record of them: from 13:58 to 19:38 no audit row names `method: "myauth"` or the test account, the only `GET /v1/auth/myauth/start` requests are the agent's own checks (15:03:52, 15:59:23), and the test account has no session. The owner chose to take the way back without them (7 Dec 2026).
- The way back is run 4 (`run-4.md`).

## For `main`

- `main`, three test flaws the passes met, none from this branch: `api.staging`'s sign-in window, `boundary.staging`'s container list against the minute heartbeat, and `unseal.staging`'s acceptance of an alert opened before its own block.
