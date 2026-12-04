// D-86 point 11 (the MyAuth demonstration branch, never merged): a test
// account on staging, for the demonstration. Staging's own synthetic owner
// cannot be used: 27 of staging's test files sign in as it.
//
// Refused: any host but staging, an address whose domain does not end in
// `.test`, an address that exists. Otherwise one transaction as
// `maintenance`, with rights it already has (migration 0004): the user, a
// credential account whose password is 32 random bytes (hashed, never kept or
// shown), the account state `enrollment_pending`, and the audit row
// `operator.create_test_account` (ids only). No membership: the account
// belongs to no organization. The caller then blocks it behind an operator
// reset of kind `mfa` (`initiateReset`), whose link the owner opens.
import { randomBytes, randomUUID } from "node:crypto";
import { appendAudit } from "@mykey/audit";
import type { UserId } from "@mykey/contracts";
import { withTransaction } from "@mykey/db";
import type pg from "pg";
import type { Auth } from "../auth.ts";
import { normalizeEmail } from "../email.ts";

/** The one host this command serves. */
export const STAGING_ORIGIN = "https://mykey-staging.nomikey.com";

export type TestAccountResult =
  | { outcome: "created"; userId: UserId }
  | { outcome: "refused"; reason: "host" | "domain" | "exists" };

export interface TestAccountDeps {
  auth: Auth;
  /** Logged in as `maintenance`. */
  pool: pg.Pool;
}

export async function createTestAccount(
  deps: TestAccountDeps,
  input: { email: string; baseUrl: string },
): Promise<TestAccountResult> {
  if (input.baseUrl !== STAGING_ORIGIN) return { outcome: "refused", reason: "host" };
  const email = normalizeEmail(input.email);
  const at = email.lastIndexOf("@");
  const domain = at === -1 ? "" : email.slice(at + 1);
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)*\.test$/.test(domain)) {
    return { outcome: "refused", reason: "domain" };
  }
  // A password no one will ever know: the owner sets their own through the reset link.
  const hash = await (
    await deps.auth.$context
  ).password.hash(randomBytes(32).toString("base64url"));
  return withTransaction(deps.pool, async (tx): Promise<TestAccountResult> => {
    await tx.query("SELECT pg_advisory_xact_lock(hashtext('mykey.create_test_account'))");
    const found = await tx.query('SELECT 1 FROM auth."user" WHERE email = $1', [email]);
    if ((found.rowCount ?? 0) > 0) return { outcome: "refused", reason: "exists" };
    const userId = randomUUID() as UserId;
    await tx.query(
      'INSERT INTO auth."user" (id, name, email, email_verified) VALUES ($1, $2, $3, true)',
      [userId, "Test account", email],
    );
    await tx.query(
      `INSERT INTO auth.account (id, account_id, provider_id, user_id, password)
       VALUES ($1, $2, 'credential', $3, $4)`,
      [randomUUID(), userId, userId, hash],
    );
    await tx.query(
      "INSERT INTO auth.account_state (user_id, state) VALUES ($1, 'enrollment_pending')",
      [userId],
    );
    await appendAudit(tx, {
      action: "operator.create_test_account",
      actor: { kind: "operator", id: null },
      source: "operator",
      organizationId: null,
      target: { kind: "user", id: userId },
      outcome: "success",
      requestId: null,
      operationId: null,
      details: {},
    });
    return { outcome: "created", userId };
  });
}
