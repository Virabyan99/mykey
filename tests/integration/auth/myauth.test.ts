// D-86 (the MyAuth demonstration branch): sign-in with MyAuth, against a
// stand-in built from MyAuth's public guide (tests/harness/myauth-fake.ts) and
// MyKey's real stores. What a callback must refuse, that every callback
// answer deletes the flow cookie, the throttle, the account states, and the
// hand-over to MyKey's own TOTP step (point 11's fresh-TOTP demonstration).
import { randomBytes, randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { MYAUTH_MARKER } from "@mykey/api";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { codeAt, createThrottle, stepAt } from "@mykey/auth";
import { createTestAccount, initiateReset } from "@mykey/auth/operator";
import { FLOW_COOKIE, newFlow, sealFlow, type MyAuthSettings } from "@mykey/auth/myauth";
import * as OTPAuth from "otpauth";
import {
  enrollOwner,
  errorOf,
  seedOwner,
  sessionCookieOf,
  startTestApi,
  type EnrolledOwner,
  type TestApi,
} from "../../harness/api.ts";
import { fakeMyAuth, type FakeMyAuth } from "../../harness/myauth-fake.ts";
import { writeFixtureDist } from "../../harness/web-dist.ts";

const REDIRECT = "https://mykey.test/v1/auth/myauth/callback";
const DELETED = `${FLOW_COOKIE}=; Max-Age=0; Path=/; HttpOnly; Secure; SameSite=Lax`;
const GENERIC = "Sign-in with MyAuth did not complete.";

let api: TestApi;
let fake: FakeMyAuth;
let owner: EnrolledOwner;
let settings: MyAuthSettings;
const SUB = `sub-${randomBytes(6).toString("hex")}`;

let sources = 0;
/** A source of its own for each call (the per-source throttle is tested on purpose below). */
const source = (): string => {
  sources += 1;
  return `203.0.113.${String(sources % 250)}`;
};

beforeAll(async () => {
  fake = await fakeMyAuth({ redirectUri: REDIRECT });
  settings = {
    issuer: fake.issuer,
    clientId: fake.clientId,
    clientSecret: fake.clientSecret,
    redirectUri: REDIRECT,
    // Set to the owner's account below, once it exists.
    link: { sub: SUB, userId: randomUUID() },
  };
  api = await startTestApi({
    config: { trustedProxy: "127.0.0.1" },
    myauth: { settings, fetch: fake.fetch },
  });
  owner = await enrollOwner(api, await seedOwner(api), { source: source() });
  settings.link.userId = owner.userId;
});

afterAll(async () => {
  await api.close();
});

beforeEach(async () => {
  await api.superuser.query("DELETE FROM app.rate_limit");
  fake.idToken = {};
  fake.userinfoSub = null;
  fake.tokenDown = false;
  settings.link.userId = owner.userId;
  settings.link.sub = SUB;
});

/** The `name=value` of the flow cookie a response set. */
function flowOf(response: Response): string {
  const set = response.headers.getSetCookie().find((c) => c.startsWith(`${FLOW_COOKIE}=`));
  if (set === undefined) throw new Error("no flow cookie");
  return set.split(";")[0] ?? "";
}

interface Started {
  flowCookie: string;
  location: string;
}

async function start(from = source()): Promise<Started> {
  const response = await api.request("GET", "/v1/auth/myauth/start", {
    headers: { "x-forwarded-for": from, origin: "" },
  });
  expect(response.status).toBe(302);
  return { flowCookie: flowOf(response), location: response.headers.get("location") ?? "" };
}

function callback(query: URLSearchParams | string, cookie: string | null, from = source()) {
  return api.request("GET", `/v1/auth/myauth/callback?${query.toString()}`, {
    ...(cookie === null ? {} : { cookie }),
    // A top-level navigation from MyAuth: no Origin, cross-site.
    headers: { "x-forwarded-for": from, origin: "", "sec-fetch-site": "cross-site" },
  });
}

/** A whole sign-in at the stand-in as `sub`: the callback's answer. */
async function signIn(sub = SUB, from = source()): Promise<Response> {
  const started = await start(from);
  return callback(fake.authorize(started.location, sub), started.flowCookie, from);
}

async function sessionCount(userId: string): Promise<number> {
  const rows = await api.superuser.query<{ n: number }>(
    "SELECT count(*)::int AS n FROM auth.session WHERE user_id = $1",
    [userId],
  );
  return rows.rows[0]?.n ?? 0;
}

async function lastSignIn(): Promise<{ outcome: string; details: Record<string, unknown> }> {
  const rows = await api.superuser.query<{ outcome: string; details: Record<string, unknown> }>(
    "SELECT outcome, details FROM audit.event WHERE action = 'auth.sign_in' ORDER BY occurred_at DESC LIMIT 1",
  );
  const row = rows.rows[0];
  if (row === undefined) throw new Error("no auth.sign_in row");
  return row;
}

/** A refused callback: the generic page, no session, the flow cookie deleted, the reason in the audit row only. */
async function expectRefused(response: Response, reason: string, before: number): Promise<void> {
  expect(response.status).toBe(403);
  expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
  expect(response.headers.getSetCookie()).toEqual([DELETED]);
  expect(response.headers.get("referrer-policy")).toBe("no-referrer");
  const page = await response.text();
  expect(page).toContain(GENERIC);
  expect(page).not.toContain(reason);
  expect(page).not.toMatch(/<script/i);
  expect(await sessionCount(owner.userId)).toBe(before);
  expect(await lastSignIn()).toEqual({
    outcome: "failure",
    details: { reason, method: "myauth" },
  });
}

describe("the start route", () => {
  it("sets the flow cookie and redirects to MyAuth's authorization endpoint; no session, no audit row", async () => {
    const rows = await api.superuser.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM audit.event",
    );
    const sessions = await sessionCount(owner.userId);
    const response = await api.request("GET", "/v1/auth/myauth/start", {
      headers: { "x-forwarded-for": source(), origin: "" },
    });
    expect(response.status).toBe(302);
    const location = new URL(response.headers.get("location") ?? "");
    expect(`${location.origin}${location.pathname}`).toBe(
      "https://auth.myauth.test/api/auth/oauth2/authorize",
    );
    expect(location.searchParams.get("redirect_uri")).toBe(REDIRECT);
    expect(location.searchParams.get("scope")).toBe("openid");
    const set = response.headers.getSetCookie();
    expect(set).toHaveLength(1);
    expect(set[0]).toMatch(
      /^__Host-mykey-myauth-flow=[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+; Max-Age=600; Path=\/; HttpOnly; Secure; SameSite=Lax$/,
    );
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    const after = await api.superuser.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM audit.event",
    );
    expect(after.rows[0]?.n).toBe(rows.rows[0]?.n);
    expect(await sessionCount(owner.userId)).toBe(sessions);
  });
});

describe("a callback makes no session", () => {
  it("with a wrong state", async () => {
    const before = await sessionCount(owner.userId);
    const started = await start();
    const back = fake.authorize(started.location, SUB);
    back.set("state", newFlow(Date.now()).state);
    await expectRefused(await callback(back, started.flowCookie), "state", before);
  });

  it("with no flow cookie, and with one that is not ours", async () => {
    const before = await sessionCount(owner.userId);
    const started = await start();
    const back = fake.authorize(started.location, SUB);
    await expectRefused(await callback(back, null), "flow", before);
    const forged = `${FLOW_COOKIE}=${started.flowCookie.split("=")[1]?.split(".")[0] ?? ""}.AAAA`;
    await expectRefused(await callback(back, forged), "flow", before);
  });

  it("with a wrong nonce in the ID token", async () => {
    const before = await sessionCount(owner.userId);
    fake.idToken = { nonce: newFlow(Date.now()).nonce };
    await expectRefused(await signIn(), "nonce", before);
  });

  it("with a code for another PKCE verifier", async () => {
    const before = await sessionCount(owner.userId);
    const flow = newFlow(Date.now());
    const started = await start();
    const back = fake.authorize(started.location, SUB);
    // The browser's own state and nonce, another verifier: only PKCE can tell.
    const state = back.get("state") ?? "";
    const nonce = new URL(started.location).searchParams.get("nonce") ?? "";
    const cookie = `${FLOW_COOKIE}=${sealFlow(api.keys, { ...flow, state, nonce })}`;
    await expectRefused(await callback(back, cookie), "provider", before);
  });

  it("with an ID token from another issuer, for another audience, with a bad signature, or past its expiry", async () => {
    const before = await sessionCount(owner.userId);
    for (const change of [
      { iss: "https://elsewhere.test/api/auth" },
      { aud: "another-client" },
      { foreignKey: true },
      { expIn: -300 },
    ]) {
      fake.idToken = change;
      await expectRefused(await signIn(), "token", before);
    }
  });

  it("with a wrong callback iss, or none", async () => {
    const before = await sessionCount(owner.userId);
    for (const iss of ["https://elsewhere.test/api/auth", `${fake.issuer}/`, null]) {
      const started = await start();
      const back = fake.authorize(started.location, SUB);
      if (iss === null) back.delete("iss");
      else back.set("iss", iss);
      await expectRefused(await callback(back, started.flowCookie), "issuer", before);
    }
  });

  it("when the person pressed Deny at MyAuth", async () => {
    const before = await sessionCount(owner.userId);
    const started = await start();
    const state = new URL(started.location).searchParams.get("state") ?? "";
    const back = new URLSearchParams({ error: "access_denied", state, iss: fake.issuer });
    await expectRefused(await callback(back, started.flowCookie), "denied", before);
  });

  it("for a valid MyAuth sign-in whose sub is not the linked one", async () => {
    const before = await sessionCount(owner.userId);
    await expectRefused(await signIn("someone-else"), "subject", before);
  });

  it("when UserInfo names another person, or the token endpoint is down", async () => {
    const before = await sessionCount(owner.userId);
    fake.userinfoSub = "someone-else";
    await expectRefused(await signIn(), "userinfo", before);
    fake.userinfoSub = null;
    fake.tokenDown = true;
    await expectRefused(await signIn(), "provider", before);
  });

  it("when the same cookie and code come back a second time (a code works once)", async () => {
    const started = await start();
    const back = fake.authorize(started.location, SUB);
    const first = await callback(back, started.flowCookie);
    expect(first.status).toBe(200);
    const before = await sessionCount(owner.userId);
    await expectRefused(await callback(back, started.flowCookie), "provider", before);
  });
});

/** An account of no organization in `state`, made as an operator makes one (maintenance). */
async function seedAccount(
  state: string,
): Promise<{ userId: string; email: string; password: string }> {
  const userId = randomUUID();
  const email = `state-${randomUUID().slice(0, 8)}@example.test`;
  const password = randomBytes(18).toString("base64url");
  const hash = await (await api.auth.$context).password.hash(password);
  const maintenance = api.database.pool("maintenance");
  await maintenance.query(
    'INSERT INTO auth."user" (id, name, email, email_verified) VALUES ($1, $2, $3, true)',
    [userId, "Synthetic", email],
  );
  await maintenance.query(
    "INSERT INTO auth.account (id, account_id, provider_id, user_id, password) VALUES ($1, $2, 'credential', $3, $4)",
    [randomUUID(), userId, userId, hash],
  );
  await maintenance.query("INSERT INTO auth.account_state (user_id, state) VALUES ($1, $2)", [
    userId,
    state,
  ]);
  return { userId, email, password };
}

describe("the account states, exactly as the password step treats them", () => {
  /** What the password step and the MyAuth step answer for an account in `state`. */
  async function both(state: string): Promise<{ password: number; myauth: number }> {
    const user = await seedAccount(state);
    const password = await api.request("POST", "/v1/auth/sign-in/email", {
      body: { email: user.email, password: user.password },
      headers: { "x-forwarded-for": source() },
    });
    settings.link.userId = user.userId;
    const myauth = await signIn();
    return { password: password.status, myauth: myauth.status };
  }

  it("disabled and recovery_pending are refused by both; enrollment_pending and active are admitted by both, to password_verified", async () => {
    expect(await both("disabled")).toEqual({ password: 401, myauth: 403 });
    expect(await lastSignIn()).toEqual({
      outcome: "failure",
      details: { reason: "account", method: "myauth" },
    });
    expect(await both("recovery_pending")).toEqual({ password: 401, myauth: 403 });
    expect(await both("enrollment_pending")).toEqual({ password: 200, myauth: 200 });
    expect(await both("active")).toEqual({ password: 200, myauth: 200 });
  });

  it("a link to an account that does not exist is refused like a disabled one", async () => {
    settings.link.userId = randomUUID();
    const response = await signIn();
    expect(response.status).toBe(403);
    expect(await lastSignIn()).toEqual({
      outcome: "failure",
      details: { reason: "account", method: "myauth" },
    });
  });
});

describe("the flow cookie is deleted on every callback answer (D-86 point 6)", () => {
  it("on success, on a refusal, on a throttled callback and on a closed gate", async () => {
    const success = await signIn();
    expect(success.status).toBe(200);
    expect(success.headers.getSetCookie()).toContain(DELETED);
    const refused = await callback("code=x&state=y", null);
    expect(refused.headers.getSetCookie()).toEqual([DELETED]);
    api.setGate("closed");
    try {
      const closed = await callback("code=x&state=y", null);
      expect(closed.status).toBe(503);
      expect(closed.headers.getSetCookie()).toEqual([DELETED]);
    } finally {
      api.setGate("open");
    }
    // A duplicated parameter is refused by the pipeline before the handler: still deleted.
    const malformed = await callback("state=a&state=b", null);
    expect(malformed.status).toBe(400);
    expect(malformed.headers.getSetCookie()).toEqual([DELETED]);
  });
});

describe("throttling (D-86 point 10.1)", () => {
  it("callbacks count against the source in the sign-in throttle; over the limit, MyAuth is not called", async () => {
    const from = source();
    for (let i = 0; i < 5; i += 1) {
      const answer = await callback("code=x&state=y", null, from);
      expect(answer.status).toBe(403);
    }
    const started = await start(from);
    const back = fake.authorize(started.location, SUB);
    const asked = fake.requests.length;
    const throttled = await callback(back, started.flowCookie, from);
    expect(throttled.status).toBe(403);
    expect(throttled.headers.getSetCookie()).toEqual([DELETED]);
    expect(await throttled.text()).toContain(GENERIC);
    expect(fake.requests.length).toBe(asked);
    const row = await api.superuser.query<{ details: Record<string, unknown> }>(
      "SELECT details FROM audit.event WHERE action = 'auth.throttled' ORDER BY occurred_at DESC LIMIT 1",
    );
    expect(row.rows[0]?.details).toEqual({ phase: "password" });
    // The same source's password sign-in shares the budget.
    const password = await api.request("POST", "/v1/auth/sign-in/email", {
      body: { email: owner.email, password: owner.password },
      headers: { "x-forwarded-for": from },
    });
    expect(password.status).toBe(429);
  });
});

describe("the hand-over to MyKey's own sign-in (D-86 points 5 and 10.5)", () => {
  it("ends on a page of MyKey's origin that sends the browser on, with the session cookie of the password step", async () => {
    const before = await sessionCount(owner.userId);
    const response = await signIn();
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    expect(response.headers.get("content-security-policy")).toContain("default-src 'none'");
    const page = await response.text();
    expect(page).toContain('<meta http-equiv="refresh" content="0; url=/">');
    expect(page).toContain('<a href="/">');
    expect(page).not.toMatch(/<script/i);
    const session = response.headers
      .getSetCookie()
      .find((c) => c.startsWith("__Secure-better-auth.session_token="));
    expect(session).toMatch(/; HttpOnly; Secure; SameSite=Strict$/);
    expect(await sessionCount(owner.userId)).toBe(before + 1);
    expect(await lastSignIn()).toEqual({ outcome: "success", details: { method: "myauth" } });
    // The session list describes the client (FR-1.06).
    const row = await api.superuser.query<{
      phase: string;
      ip_address: string;
      user_agent: string;
    }>(
      "SELECT phase, ip_address, user_agent FROM auth.session WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1",
      [owner.userId],
    );
    expect(row.rows[0]?.phase).toBe("password_verified");
    expect(row.rows[0]?.ip_address).toMatch(/^203\.0\.113\.\d+$/);
  });

  it("a password sign-in still writes the same audit details as before: none on success", async () => {
    const response = await api.request("POST", "/v1/auth/sign-in/email", {
      body: { email: owner.email, password: owner.password },
      headers: { "x-forwarded-for": source() },
    });
    expect(response.status).toBe(200);
    expect(await lastSignIn()).toEqual({ outcome: "success", details: {} });
  });
});

describe("the test account and fresh TOTP after a MyAuth sign-in (D-86 point 11)", () => {
  it("MyAuth session → mfa_incomplete → TOTP step → step-up after 601 s, on an account of no organization", async () => {
    const maintenance = api.database.pool("maintenance");
    const email = `demo-${randomUUID().slice(0, 8)}@example.test`;
    const created = await createTestAccount(
      { auth: api.auth, pool: maintenance },
      { email, baseUrl: "https://mykey-staging.nomikey.com" },
    );
    if (created.outcome !== "created") throw new Error(created.outcome);
    const issued = await initiateReset(
      {
        pool: maintenance,
        keys: api.keys,
        throttle: createThrottle({ pool: maintenance, ring: api.keys.rateLimit }),
      },
      { email, kind: "mfa" },
    );
    if (issued.outcome !== "issued") throw new Error(issued.outcome);
    // The owner's part, in a browser: the link, a password, an authenticator.
    const password = `${randomBytes(12).toString("base64url")}-Aa1`;
    const completed = await api.request("POST", "/v1/auth/reset/complete", {
      body: { token: issued.token, newPassword: password },
      headers: { "x-forwarded-for": source() },
    });
    expect(await completed.json()).toEqual({ next: "enroll" });
    const challenge = sessionCookieOf(completed);
    const enrolled = await api.request("POST", "/v1/auth/totp/enroll", {
      body: {},
      cookie: challenge,
      headers: { "x-forwarded-for": source() },
    });
    const { secret } = (await enrolled.json()) as { secret: string };
    const seed = OTPAuth.Secret.fromBase32(secret).bytes;
    const activated = await api.request("POST", "/v1/auth/totp/activate", {
      body: { code: codeAt(seed, stepAt(new Date())) },
      cookie: challenge,
      headers: { "x-forwarded-for": source() },
    });
    expect(activated.status).toBe(200);

    settings.link.userId = created.userId;
    const memberships = await api.superuser.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM app.membership WHERE user_id = $1",
      [created.userId],
    );
    expect(memberships.rows[0]?.n).toBe(0);

    // 1. After MyAuth, before MyKey's TOTP step, the session reaches nothing.
    const myauth = await signIn();
    expect(myauth.status).toBe(200);
    const cookie = sessionCookieOf(myauth);
    for (const [method, path] of [
      ["GET", "/v1/organizations"],
      ["GET", "/v1/auth/sessions"],
    ] as const) {
      const refused = await api.request(method, path, {
        cookie,
        headers: { "x-forwarded-for": source() },
      });
      expect(refused.status, path).toBe(401);
      expect((await errorOf(refused)).code, path).toBe("mfa_incomplete");
    }
    const regenerateEarly = await api.request("POST", "/v1/auth/recovery/regenerate", {
      body: {},
      cookie,
      headers: { "x-forwarded-for": source() },
    });
    // The auth module's own refusal of a step the session is not in (existing behaviour).
    expect(regenerateEarly.status).toBe(409);
    expect((await errorOf(regenerateEarly)).code).toBe("state_conflict");

    // 2. MyKey's own TOTP step completes the sign-in.
    const now = new Date(Date.now() + 7_000_000);
    const verified = await api.request("POST", "/v1/auth/totp/verify", {
      body: { code: codeAt(seed, stepAt(now)) },
      cookie,
      headers: { "x-forwarded-for": source(), "x-test-now": now.toISOString() },
    });
    expect(verified.status).toBe(200);
    const complete = sessionCookieOf(verified);
    const organizations = await api.request("GET", "/v1/organizations", {
      cookie: complete,
      headers: { "x-forwarded-for": source() },
    });
    expect(organizations.status).toBe(200);

    // 3. More than 600 s after that step, regeneration asks for a fresh TOTP first.
    const session = await api.request("GET", "/v1/auth/get-session", {
      cookie: complete,
      headers: { "x-forwarded-for": source() },
    });
    const sessionId = ((await session.json()) as { session: { id: string } }).session.id;
    await api.superuser.query(
      "UPDATE auth.session SET totp_verified_at = now() - make_interval(secs => 601) WHERE id = $1",
      [sessionId],
    );
    const stale = await api.request("POST", "/v1/auth/recovery/regenerate", {
      body: {},
      cookie: complete,
      headers: { "x-forwarded-for": source() },
    });
    expect(stale.status).toBe(403);
    expect((await errorOf(stale)).code).toBe("fresh_verification_required");
    const later = new Date(now.getTime() + 120_000);
    const stepped = await api.request("POST", "/v1/auth/totp/step-up", {
      body: { code: codeAt(seed, stepAt(later)) },
      cookie: complete,
      headers: { "x-forwarded-for": source(), "x-test-now": later.toISOString() },
    });
    expect(stepped.status).toBe(200);
    const regenerated = await api.request("POST", "/v1/auth/recovery/regenerate", {
      body: {},
      cookie: complete,
      headers: { "x-forwarded-for": source() },
    });
    expect(regenerated.status).toBe(200);
  });
});

describe("the sign-in page's marker", () => {
  it("is in the workspace's index only where MyAuth is configured", async () => {
    const directory = writeFixtureDist();
    const marked = await startTestApi({
      config: { webDirectory: directory },
      myauth: { settings, fetch: fake.fetch },
    });
    const plain = await startTestApi({ config: { webDirectory: directory } });
    try {
      const withIt = await (await marked.request("GET", "/sign-in")).text();
      const without = await (await plain.request("GET", "/sign-in")).text();
      expect(withIt).toContain(MYAUTH_MARKER);
      expect(without).not.toContain("mykey-myauth");
    } finally {
      await marked.close();
      await plain.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });
});

describe("without the issuer setting", () => {
  it("both routes answer the terminal 404 and set no cookie", async () => {
    const plain = await startTestApi();
    try {
      for (const path of ["/v1/auth/myauth/start", "/v1/auth/myauth/callback?code=x&state=y"]) {
        const response = await plain.request("GET", path, { headers: { origin: "" } });
        expect(response.status, path).toBe(404);
        expect((await errorOf(response)).code).toBe("not_found");
        expect(response.headers.getSetCookie(), path).toEqual([]);
      }
    } finally {
      await plain.close();
    }
  });
});
