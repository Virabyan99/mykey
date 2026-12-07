# D-86 Run 4: the way back

**Date:** 7 Dec 2026 (times UTC). **Branch:** `demo/myauth-staging` for the deploy and `myauth-off`; `main` at `f53e711`, checked out in the clean clone `~/mykey-release/src`, for `push`, `apply`, `up` and `boundary.staging`. **Host:** staging only.

D-86 point 9, in its order, on the owner's word (7 Dec 2026). The full staging pass was not run (owner).

**Before:** the MyAuth client "MyKey staging" (`fVJrMmUwxIielnjRvIenzRsuAqeUhCFs`) was already disabled in MyAuth, not deleted, and stays disabled (owner). Staging ran `host-v0.86.1`, build `2c0c568ce6ee` (19:40:03), with MyAuth on.

## Steps

| Step                                                   | Time              | Result                                                                                                                                                                                                                                                                                                                                     |
| ------------------------------------------------------ | ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1. Deploy `host-v0.10.0` (branch checkout)             | 19:40:04–19:43:55 | Gate open at epoch 74, build `5e13f421a4e6`. No migration (both releases end at `0019`).                                                                                                                                                                                                                                                   |
| 1. Push (`main`)                                       | 19:44:07–19:44:20 | `main`'s host files pushed and read back.                                                                                                                                                                                                                                                                                                  |
| 1. Apply firewall (`main`)                             | 19:44:28–19:44:38 | Applied with its 300 s revert; the owner's `confirm` from a new terminal ("cancelled mykey-revert-firewall.timer"); at 19:45:38 no revert pending, the firewall loaded. At 19:46:30 the `inet mykey` table named neither `147.135.112.27` nor `mk-idp`.                                                                                    |
| 1. `up` (`main`)                                       | 19:46:37–19:47:13 | The API on `bao`, `db` and `edge` only, no `dns` setting; the edge recreated without the `mykey.d86` label and without the MyAuth router.                                                                                                                                                                                                  |
| 1. `myauth-off` (branch)                               | 19:47:25–19:47:32 | "MyAuth secret shredded, settings and mk-idp removed".                                                                                                                                                                                                                                                                                     |
| 2. Checks                                              | 19:47:35–19:47:55 | Below.                                                                                                                                                                                                                                                                                                                                     |
| 2. `boundary.staging` (`main`'s, from the clean clone) | 19:48:54–20:03:51 | **12/12**, its reboot and its read-only checks of production included. Docker Desktop was started for its port scans and stopped after. The evidence files it rewrote in the clean clone were restored.                                                                                                                                    |
| 3. The owner's sign-in, the old way                    | 20:18:35–20:19:13 | `auth.sign_in success` with no `method` (the password form), `auth.mfa_complete failure {"reason":"invalid"}` at 20:19:06, `auth.mfa_complete success {"method":"totp"}` at 20:19:13; the test account.                                                                                                                                    |
| 4. Block                                               | 19:59–20:20:17    | `ops reset-account --email mykey-demo@example.test --kind mfa`: `operator.reset_initiate` at 20:20:13; the account `recovery_pending`, no session left. The link's file (`20261207T202016Z-reset-link`, found as the one new name in `~/.mykey/out/`) was shredded unread at 20:20:17; its token stays unused until it expires (20:35:13). |

## Step 2's checks

| Check                                                                           | Result                                                                        |
| ------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `/v1/version`                                                                   | `{"apiMajor":1,"build":"5e13f421a4e6"}`: `host-v0.10.0`                       |
| `GET /v1/auth/myauth/start`, `GET /v1/auth/myauth/callback` (also with a query) | `404`, the API's own `not_found` envelope, no cookie                          |
| `/sign-in`                                                                      | `200`, no mention of MyAuth                                                   |
| The `mk-idp` network                                                            | gone (`mykey_bao`, `mykey_db`, `mykey_edge`, `mykey_kms`, `mykey_pub` remain) |
| The rule to `147.135.112.27` TCP 443                                            | gone: no rule of any table names `147.135.112.27` or `mk-idp`                 |
| `/etc/mykey/secrets/api/myauth-client-secret`                                   | absent (its presence only was read)                                           |
| `MYKEY_MYAUTH_*` in `host.env`                                                  | none                                                                          |
| Status                                                                          | gate open, sealed false, no alert open, no failed unit, no revert pending     |

## Did any command of runs 1 to 4 contact MyKey production?

**Nothing changed production, and no command of these runs was aimed at it**, but staging test files read it from outside, as every staging pass does:

- **No `host.ts` command named production.** Every one named `staging`, and the branch's `host.ts` refuses production for `push`, `apply`, `deploy`, `image`, `up`, `env` and the two `myauth-*` commands (interpretation 9). The session's command record holds no `host.ts prod` and no request to `mykey.nomikey.com` by `curl`.
- **`boundary.staging`'s "production, read-only checks from outside"** ran with every run of that file: 4 Dec 18:18 and 19:17 (run 2), 7 Dec 13:59, 15:11 and 15:33 (run 3), 19:48 (this run). It scans production's public address (`nmap`, from a local container), signs in over SSH through the VPN and reads `wg show wg0 latest-handshakes` and `docker inspect $(docker ps -q)`, tries SSH without a key (refused), and tries ports 80, 5432, 8200 and 8443. On 7 Dec 13:59 the scan failed to start (Docker was off); the SSH reads ran.
- **`transport.staging`** asked production's public `/health` over HTTPS (TLS 1.1 refused, 1.2 and 1.3, the certificate, the forwarded headers, the bare address): 4 Dec 20:03 (run 2), 7 Dec 14:30 (run 3).
- **`probe.staging`** read the Cloudflare probe Worker's view of production, not production itself.
- **Run 1** built and tested on the workstation and on CI only; it touched no host.

## After

Staging runs `host-v0.10.0` (`5e13f421a4e6`) with `main`'s host files, as before D-86, except for:

- `audit.event` rows of the demonstration (`operator.create_test_account`, the MyAuth sign-ins' `auth.sign_in` with `method: "myauth"`, the drill and pass rows), which stay, as every audit row does;
- the test account `f8c9f18f-86ee-4321-af41-0a05ecc34b3c` (`mykey-demo@example.test`), `recovery_pending`, a member of no organization; the row stays, as every account row does.

The releases `host-v0.86.0` and `host-v0.86.1` stay in `~/mykey-release/`, unpublished. The branch is never merged.
