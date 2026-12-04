// D-86 point 11 (the MyAuth demonstration branch): `ops create-test-account`.
// Staging only, a `.test` address only, a new address only. One transaction
// as `maintenance` (user, a credential whose password nobody ever knows,
// `enrollment_pending`, `operator.create_test_account`), then the existing
// reset of kind `mfa`, whose link goes to a file. No membership.
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { generateKeyFiles } from "@mykey/auth";
import { runOps, type OpsEnv } from "@mykey/ops";
import { prepareDatabase, run, type TestDatabase } from "../database/setup.ts";

const STAGING = "https://mykey-staging.nomikey.com";

let db: TestDatabase;
let keysDirectory: string;
let home: string;

beforeAll(async () => {
  db = await prepareDatabase();
  keysDirectory = mkdtempSync(join(tmpdir(), "mykey-ops-keys-"));
  generateKeyFiles(keysDirectory);
  home = mkdtempSync(join(tmpdir(), "mykey-ops-home-"));
});

afterAll(async () => {
  await db.drop();
  rmSync(keysDirectory, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
});

async function ops(
  argv: string[],
  baseUrl = STAGING,
): Promise<{ code: number; stdout: string; stderr: string }> {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const out: Buffer[] = [];
  const err: Buffer[] = [];
  stdout.on("data", (chunk: Buffer) => out.push(chunk));
  stderr.on("data", (chunk: Buffer) => err.push(chunk));
  stdin.end();
  const env: OpsEnv = { database: db.targets.maintenance, keysDirectory, baseUrl, home };
  const code = await runOps(argv, { stdin, stdout, stderr, env });
  return {
    code,
    stdout: Buffer.concat(out).toString("utf8"),
    stderr: Buffer.concat(err).toString("utf8"),
  };
}

const address = (domain = "example.test"): string =>
  `demo-${randomBytes(4).toString("hex")}@${domain}`;

async function users(email: string): Promise<number> {
  const rows = await run<{ n: number }>(
    db.pool("superuser"),
    'SELECT count(*)::int AS n FROM auth."user" WHERE email = $1',
    [email],
  );
  return rows[0]?.n ?? 0;
}

describe("ops create-test-account (D-86 point 11)", () => {
  it("refuses any host but staging, production first", async () => {
    for (const baseUrl of [
      "https://mykey.nomikey.com",
      "https://mykey.test",
      "https://drill.test",
    ]) {
      const email = address();
      const result = await ops(["create-test-account", "--email", email], baseUrl);
      expect(result.code, baseUrl).toBe(2);
      expect(result.stdout).toBe("refused: host\n");
      expect(await users(email)).toBe(0);
    }
  });

  it("refuses an address whose domain does not end in .test", async () => {
    for (const domain of [
      "example.com",
      "mykey.invalid",
      "test",
      "example.test.com",
      "exampletest",
    ]) {
      const email = address(domain);
      const result = await ops(["create-test-account", "--email", email]);
      expect(result.code, domain).toBe(2);
      expect(result.stdout).toBe("refused: domain\n");
      expect(await users(email)).toBe(0);
    }
  });

  it("creates the account, blocks it behind an mfa reset link in a file, and prints ids and the path only", async () => {
    const email = address();
    const result = await ops(["create-test-account", "--email", email.toUpperCase()]);
    expect(result.stderr).toBe("");
    expect(result.code).toBe(0);
    const match = /^created user ([0-9a-f-]{36}); reset link in (\S+); expires (\S+)\n$/.exec(
      result.stdout,
    );
    expect(match).not.toBeNull();
    const [, userId = "", path = ""] = match ?? [];
    if (process.platform !== "win32") expect(statSync(path).mode & 0o077).toBe(0);
    expect(readFileSync(path, "utf8")).toMatch(
      /^https:\/\/mykey-staging\.nomikey\.com\/reset#t=[A-Za-z0-9_-]{43}&k=mfa\n$/,
    );

    const superuser = db.pool("superuser");
    const [state] = await run<{ state: string; email: string }>(
      superuser,
      'SELECT s.state, u.email FROM auth.account_state s JOIN auth."user" u ON u.id = s.user_id WHERE u.id = $1',
      [userId],
    );
    // Stored lower-case, as sign-in looks it up; blocked until the owner opens the link.
    expect(state).toEqual({ state: "recovery_pending", email });
    const [account] = await run<{ provider_id: string; password: string }>(
      superuser,
      "SELECT provider_id, password FROM auth.account WHERE user_id = $1",
      [userId],
    );
    expect(account?.provider_id).toBe("credential");
    expect((account?.password ?? "").length).toBeGreaterThan(20);
    expect(result.stdout).not.toContain(account?.password ?? "-");
    const memberships = await run<{ n: number }>(
      superuser,
      "SELECT count(*)::int AS n FROM app.membership WHERE user_id = $1",
      [userId],
    );
    expect(memberships[0]?.n).toBe(0);
    const audit = await run<{ action: string; details: unknown; actor_kind: string }>(
      superuser,
      `SELECT action, details, actor_kind FROM audit.event
        WHERE target_id = $1 ORDER BY occurred_at`,
      [userId],
    );
    expect(audit.map((row) => [row.action, row.details])).toEqual([
      ["operator.create_test_account", {}],
      ["operator.reset_initiate", { kind: "mfa" }],
    ]);
  });

  it("refuses an address that exists, and changes nothing of it", async () => {
    const email = address();
    expect((await ops(["create-test-account", "--email", email])).code).toBe(0);
    const again = await ops(["create-test-account", "--email", email]);
    expect(again.code).toBe(2);
    expect(again.stdout).toBe("refused: exists\n");
    expect(await users(email)).toBe(1);
  });

  it("takes no secret flag", async () => {
    const result = await ops(["create-test-account", "--email", address(), "--password", "x"]);
    expect(result.code).toBe(64);
  });
});
