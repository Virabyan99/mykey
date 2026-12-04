// ops create-test-account --email <address>   (D-86 point 11, the MyAuth demonstration branch)
//
// Staging only. Creates an account of no organization with a password nobody
// knows (`createTestAccount`), then blocks it behind an operator reset of kind
// `mfa`: the link goes to ~/.mykey/out/<timestamp>-reset-link (0600) and only
// the path, the user id and the expiry are printed. The owner opens the link,
// sets a password and enrolls an authenticator in their own browser.
// Exit 0 created, 2 refused (host, domain, exists), 1 failed.
import { createAuth, createThrottle, loadAuthKeys } from "@mykey/auth";
import { createTestAccount, initiateReset, resetLink } from "@mykey/auth/operator";
import { LIMITS } from "@mykey/contracts";
import { createPool } from "@mykey/db";
import { drizzle } from "drizzle-orm/node-postgres";
import { EXIT, type OpsCommand } from "../cli.ts";
import { writeSecretFile } from "../output.ts";

export const createTestAccountCommand: OpsCommand = {
  flags: ["email"],
  summary: "staging only (D-86): a test account of no organization, behind an mfa reset link",
  async run(flags, io) {
    const email = flags.email;
    if (email === undefined) {
      io.stderr.write("create-test-account: --email is required\n");
      return EXIT.usage;
    }
    const { database, keysDirectory, baseUrl } = io.env;
    if (database === undefined || keysDirectory === undefined || baseUrl === undefined) {
      io.stderr.write(
        "create-test-account: run through host.ts staging ops (no database or keys)\n",
      );
      return EXIT.failed;
    }
    const keys = loadAuthKeys(keysDirectory);
    const pool = createPool(database, { max: LIMITS.db.opsPool });
    try {
      const auth = createAuth({ db: drizzle(pool), keys, baseURL: baseUrl });
      const created = await createTestAccount({ auth, pool }, { email, baseUrl });
      if (created.outcome === "refused") {
        io.stdout.write(`refused: ${created.reason}\n`);
        return EXIT.refused;
      }
      const reset = await initiateReset(
        { pool, keys, throttle: createThrottle({ pool, ring: keys.rateLimit }) },
        { email, kind: "mfa" },
      );
      if (reset.outcome === "refused") {
        io.stdout.write(
          `created user ${created.userId}; the reset was refused (${reset.reason}): run reset-account --kind mfa\n`,
        );
        return EXIT.failed;
      }
      const path = writeSecretFile(
        "reset-link",
        `${resetLink(baseUrl, reset.token, "mfa")}\n`,
        io.env.home === undefined ? {} : { home: io.env.home },
      );
      io.stdout.write(
        `created user ${created.userId}; reset link in ${path}; expires ${reset.expiresAt.toISOString()}\n`,
      );
      return EXIT.ok;
    } catch (error) {
      io.stderr.write(
        `create-test-account failed: ${error instanceof Error ? error.constructor.name : "error"}\n`,
      );
      return EXIT.failed;
    } finally {
      await pool.end();
    }
  },
};
