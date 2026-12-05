# D-86 Run 2: the first part of the Run 11 way, with MyAuth off

**Date:** 4–5 Dec 2026 (times UTC). **Branch:** `demo/myauth-staging`. **Host:** staging only. Production was not touched.

**Owner's word (4 Dec 2026):**

- The interpretations of run 1 are accepted: the throttle counts every callback; `enrollment_pending` goes to enrolment, as in the password step; the callback's GET writes rows, protected by `state`.
- No new person is created in MyAuth. The link uses MyAuth's existing user `mykey-trial`, `sub` `10ebead6-2ebe-46e8-88d5-edbf05a3c238`.
- Run steps 0 to 4 and stop. The three MyAuth settings are not set, no secret is put on staging, and nothing is registered in MyAuth.

None of those three things was done.

## Steps and times

| Step                                  | Time                                                                            | Result                                                                                                                                                                                                                                       |
| ------------------------------------- | ------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0. Before                             | 15:12:19                                                                        | `host-v0.10.0`, build `5e13f421a4e6`. Staging's dated work (seal certificate by 17 Dec, `pair-30-day` from 17 Dec, W-2 on 20 Dec) is not touched by this run.                                                                                |
| 1. Build `host-v0.86.0`               | 15:12:56–15:31:28, failed; 15:58:14–16:11:01                                    | The first build stopped at its dependency scan (24 new upstream advisories, reviewed on this branch only: `f830518`). The second passed every scan. Commit `f8305186bbea`. Not published.                                                    |
| 2. Push                               | 16:11:11–16:11:20                                                               | Pushed and read back.                                                                                                                                                                                                                        |
| 2. Firewall                           | 16:11:25 and 17:51:06, both reverted unconfirmed; 18:08:20, confirmed ~18:09:30 | The first two windows passed before the owner's `confirm` (reverts at 16:16:31 and ~17:56). At 18:10:02 the `mk-idp` rule was in the live ruleset and no revert was pending.                                                                 |
| 3. Deploy `host-v0.86.0`, MyAuth off  | 18:10:34–18:17:18                                                               | Gate open at epoch 29, build `f8305186bbea`, no migration applied.                                                                                                                                                                           |
| 3. Checks                             | 18:17:27–18:17:34                                                               | `/v1/version` build `f8305186bbea`. `/v1/auth/myauth/start` and `/v1/auth/myauth/callback` both answer the API's own `404 not_found`, no cookie. `/sign-in` holds no `mykey-myauth` marker and no "myauth" anywhere.                         |
| 3. `boundary.staging`                 | 18:18:33–18:34:20                                                               | **Red, 10 of 12.** See [the finding](#the-finding-the-api-could-resolve-public-names). The owner chose to fix it as `host-v0.86.1`.                                                                                                          |
| Fix                                   | 18:39–18:52                                                                     | `f486c56`: `dns: ["127.0.0.1"]` on the API; the compose test and `boundary.staging` changed test-first. `check` green.                                                                                                                       |
| CI                                    | 18:52:26                                                                        | [47402328126](https://github.com/Virabyan99/mykey/actions/runs/47402328126) on `2c0c568`: all green, `scans` included.                                                                                                                       |
| 1′. Build `host-v0.86.1`              | 18:52:34–19:09:35                                                               | Commit `2c0c568ce6ee`, every scan passed, last migration `0019`. Not published.                                                                                                                                                              |
| 2′. Push                              | 19:09:51–19:10:04                                                               | The compose file changed; the firewall did not, so no `apply`.                                                                                                                                                                               |
| 3′. Deploy `host-v0.86.1`, MyAuth off | 19:10:11–19:16:25                                                               | Gate open at epoch 32, build `2c0c568ce6ee`, no migration applied.                                                                                                                                                                           |
| 3′. Checks                            | 19:16:41–19:17:12                                                               | Build `2c0c568ce6ee`. Both MyAuth routes `404 not_found`. No MyAuth link on `/sign-in`. The API container: `Dns ["127.0.0.1"]`, a public name does not resolve, `postgres` does, MyAuth's address answers on 443, an arbitrary one does not. |
| 3′. Every staging file                | 19:17:22–00:29:30                                                               | [Below](#the-staging-pass-on-host-v0861). All green at the end, two files on a rerun.                                                                                                                                                        |
| 4. `create-test-account`              | 00:29:56–00:30:20                                                               | Account `f8c9f18f-86ee-4321-af41-0a05ecc34b3c` (`mykey-demo@example.test`). The link's file: `~/.mykey/out/20261205T003019Z-reset-link`, expiring 00:45:15. The link was never read or shown.                                                |
| After                                 | 00:29:38                                                                        | `host-v0.86.1`, build `2c0c568ce6ee`. Gate open, sealed false, `reviewOpen` 0, `operationsUnresolved` 0, no alert open, no failed unit, no revert pending.                                                                                   |

## The finding: the API could resolve public names

D-86 point 4: "No DNS: the resolver's port 53 stays closed to `mk-idp`." The firewall keeps it closed: only `mk-pub` and `mk-kms` may reach the `dns` set. Yet on `host-v0.86.0` a container on `mk-idp`, and the API container itself, resolved public names (`boundary.staging`: `dns: true`, twice, before and after its reboot).

- **Why:** Docker's own resolver (`127.0.0.11`) answers public names on any bridge that is not `internal`. It forwards them from the host's namespace to the host's resolver (`ExtServers: [host(127.0.0.53)]` in the container's `resolv.conf`). The firewall cannot tell those queries from the host's own. The other bridges of the API (`edge`, `db`, `bao`) are `internal`, which is why the API had no resolver before D-86.
- **What it meant:** from 18:15 to 19:15, staging's API process had a second way out, through DNS queries. MyAuth was off throughout, and production was never involved.
- **The fix** (`f486c56`, owner's choice): Compose gives the API an upstream resolver that answers nothing, `dns: ["127.0.0.1"]`. Docker's resolver still answers the stack's own names (`postgres`, `openbao`); MyAuth's name is the fixed host entry, as before. A throwaway container on `mk-idp` with `--dns 127.0.0.1` or `--dns 10.78.5.1` resolved no public name and still reached MyAuth on 443.
- **The tests:**
  - `compose.test.ts` requires that setting on `api` and on no other service; it failed before the change.
  - `boundary.staging` now states the bare network as it is (Docker's resolver answers on it) and checks the API container itself, with `getent` (the API's own lookup): public names fail, `postgres` resolves, MyAuth answers on 443, an arbitrary address does not. The same probe gave `dns=1` on `host-v0.86.0` and `dns=0` on `host-v0.86.1`.
  - Busybox's `nslookup` fails on `postgres` in every case: it tries the host's search domain (`openstacklocal`). It cannot show that the stack's names still resolve, so the check uses `getent`.

## The staging pass on host-v0.86.1

Every file of Session 11's pass, one at a time, `probe` last and alone. The account of step 4 did not exist yet; the owner's order puts the pass before it.

| File               | Time              | Tests                                                       |
| ------------------ | ----------------- | ----------------------------------------------------------- |
| boundary           | 19:17:22–19:34:34 | 12/12                                                       |
| api                | 19:34:35–19:37:28 | 11/12; **rerun 22:15:57–22:18:13: 12/12**                   |
| identity           | 19:37:29–19:44:11 | 15/15                                                       |
| status             | 19:44:11–19:44:34 | 3/3                                                         |
| privileges         | 19:44:34–19:44:52 | 1/1                                                         |
| secrets            | 19:44:53–19:45:19 | 4/4                                                         |
| export             | 19:45:20–19:50:10 | 3/3                                                         |
| machine            | 19:50:11–19:51:31 | 1/1                                                         |
| cli                | 19:51:31–19:54:01 | 2/2                                                         |
| workspace          | 19:54:02–19:55:14 | 1/1                                                         |
| archive            | 19:55:15–19:56:31 | 1/1                                                         |
| provisioning       | 19:56:32–20:00:43 | 5/5                                                         |
| audit              | 20:00:44–20:03:00 | 5/5                                                         |
| transport          | 20:03:01–20:03:56 | 10/10                                                       |
| token-sweep        | 20:03:57–20:05:26 | 1/1                                                         |
| sweep              | 20:05:27–20:09:30 | 10/10                                                       |
| credentials        | 20:09:31–20:10:16 | 1/1                                                         |
| reconcile          | 20:10:17–20:15:17 | 1/1                                                         |
| limits             | 20:15:17–20:15:47 | 2/2                                                         |
| backup             | 20:15:48–20:20:43 | 6/6                                                         |
| automation         | 20:20:44–20:22:33 | 2/2                                                         |
| runtime-credential | 20:22:33–20:26:38 | 3/3                                                         |
| deploy             | 20:26:38–20:35:49 | 1/1 (`0.86.1`, back to `0.10.0`, forward; ends on `0.86.1`) |
| alerts             | 20:36–22:13       | 15/16; **rerun 22:18:13–23:31:02: 16/16**                   |
| unseal             | 23:31:03–23:46:12 | 10/10                                                       |
| credential-drill   | 23:46:13–23:51:41 | 0/1; **rerun 00:19:58–00:29:30: 1/1**                       |
| probe              | 23:51:42–00:19:47 | 4/4                                                         |

Not run, as in Session 11's pass: `drill`, `redrill`, `key-loss`, `kms-expiry` (dated checkpoints and the restore drills), `agent-experiment`, `agent-guide`, `agent-runner` (the Anthropic key), `backup-night` and `host-sys-call`.

**The three first failures, none from the branch:**

1. **`api`: "the sixth sign-in attempt in a minute … is 429".** The audit rows show two owner sign-ins of the file's earlier tests at 19:37:04 and 19:37:05, then the test's three wrong passwords and `auth.throttled` at 19:37:22: five in one minute. `awaitFreshWindow(pool, 60, 40)` waits only when fewer than 40 s are left, not for a minute the file has not used. A flaw of the test's timing; the password step's throttle is `main`'s.
2. **`alerts`: "… staging with its API stopped each open health_failing".** The probe opened `health_failing` for staging at 22:07:32, 4 minutes after the API stopped (failing from 22:03:32), and delivered it. The test reads the sink-test Worker's rows by running `scripts/probe.ts` every 30 s, and a failed run counts as no rows. Those minutes were the workstation's memory exhaustion: Claude Code stopped the pass's driver at about 22:00 (its running file went on). Not proven to be the cause; the rerun, with memory freed, was green.
3. **`credential-drill`: no issuance caught in five attempts.** The trigger matched every create and froze OpenBao 1.15 to 2.0 ms after its request record (0.976 ms in D-78's run), after the create's answer had left: each credential has an accessor. The lookup that follows met the frozen OpenBao, so the token was revoked and the issuance answered `503 dependency_unavailable` (operation `rejected`, credential `revoked`), as the code says for a token that cannot be verified. The race is inside OpenBao, after the request has arrived; nothing of this branch is in it. The rerun caught attempt 3 (1.162 ms): `outcome_unknown`, `needs_review`, then quiesce, reconcile, resume and the redeploy.

**The pass was stopped once.** At about 22:00, with the workstation critically low on memory, Claude Code stopped the driver script; `alerts` ran on to its end. The owner closed other programs, Docker Desktop was stopped (no remaining file uses it), and the pass resumed on the owner's word at 22:15.

Every evidence file the staging runs rewrote was restored before this commit.

**A second link, 5 Dec 2026 06:16:27–06:16:43:** the first expired unused. `ops reset-account --email mykey-demo@example.test --kind mfa` (the same `initiateReset` that `create-test-account` ends with; the old token is superseded): same account, file `~/.mykey/out/20261205T061643Z-reset-link`, expiring 06:31:40.

**The owner set the password and the authenticator** in their own browser (audit rows, ids only): `auth.reset_complete` 06:17:48, `auth.totp_enroll` 06:17:58, `auth.totp_activate` 06:21:01, then a sign-in with password and TOTP, `auth.sign_in` 06:22:28 and `auth.mfa_complete` 06:22:37. At 06:23:16 the account is `active`, a member of no organization; the second link is consumed, the first superseded unused.

## What is next (not done; the owner's)

- The owner opens the link in their own browser, sets the password and enrolls the authenticator, then shreds the file (`shred -u <path>`). The link expires 15 minutes after it was made; a later one comes from `ops reset-account --email mykey-demo@example.test --kind mfa`.
- Then run 1's steps 5 to 8: the MyAuth client, the secret, the three settings with the link `f8c9f18f-86ee-4321-af41-0a05ecc34b3c:10ebead6-2ebe-46e8-88d5-edbf05a3c238`, `up`, and the checks. `deploy.staging` will need `MYKEY_RELEASE_NEW` to be `host-v0.86.1`.
- `main` still meets the 24 upstream advisories on its next scan (`f830518` is on this branch only), and its `boundary.staging` has no API-container DNS check because `main`'s API has no bridge that leads out.
