// D-86 point 5: the MyAuth path makes its session row with the function
// Better Auth's own signInEmail calls, never with a database write. An upgrade
// of Better Auth that changes that call fails here first.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { offlineAuth } from "@mykey/auth";

const root = join(import.meta.dirname, "..", "..", "..");
const require = createRequire(join(root, "packages", "auth", "package.json"));
const betterAuthDist = dirname(require.resolve("better-auth"));

describe("the session of a MyAuth sign-in (D-86 point 5)", () => {
  it("Better Auth is 1.7.19, and its signInEmail makes its session with internalAdapter.createSession", () => {
    const manifest = JSON.parse(
      readFileSync(join(betterAuthDist, "..", "package.json"), "utf8"),
    ) as { version: string };
    expect(manifest.version).toBe("1.7.19");
    const signIn = readFileSync(join(betterAuthDist, "api", "routes", "sign-in.mjs"), "utf8");
    expect(signIn).toContain("ctx.context.internalAdapter.createSession(user.id, ");
  });

  it("the server API exists on the context: createSession(userId, dontRememberMe, override)", async () => {
    const context = await offlineAuth().$context;
    expect(typeof context.internalAdapter.createSession).toBe("function");
  });

  it("the MyAuth path calls it exactly so, with the request's address and user agent, and writes no session row itself", () => {
    const source = readFileSync(join(root, "packages", "auth", "src", "sign-in.ts"), "utf8");
    // Compared with the formatter's line breaks and indentation taken out.
    expect(source.replace(/\s+/g, " ")).toContain(
      "context.internalAdapter.createSession(input.userId, false, { ipAddress: input.ipAddress, userAgent: input.userAgent, })",
    );
    expect(source).not.toMatch(/INSERT INTO auth\.session/i);
  });

  it("both paths share one hand-over: the password path calls it unchanged", () => {
    const source = readFileSync(join(root, "packages", "auth", "src", "sign-in.ts"), "utf8");
    const calls = source.match(/await handOver\(/g) ?? [];
    expect(calls).toHaveLength(2);
  });
});
