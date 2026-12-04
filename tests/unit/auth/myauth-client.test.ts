// D-86 point 8 and MyAuth's guide ("Web application sign-in", steps 1 to 6):
// discovery from the issuer with a strict issuer comparison, the key set
// from the discovery document, the authorization code with S256 PKCE, state
// and nonce, the token request with client_secret_basic, scope openid only,
// and every check of the ID token.
import { createHash, randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { createMyAuthClient, newFlow, type MyAuthClient } from "@mykey/auth/myauth";
import { fakeMyAuth, type FakeMyAuth } from "../../harness/myauth-fake.ts";

const REDIRECT = "https://mykey-staging.nomikey.com/v1/auth/myauth/callback";

let fake: FakeMyAuth;
let client: MyAuthClient;

beforeEach(async () => {
  fake = await fakeMyAuth({ redirectUri: REDIRECT });
  client = clientFor(fake);
});

function clientFor(provider: FakeMyAuth): MyAuthClient {
  return createMyAuthClient(
    {
      issuer: provider.issuer,
      clientId: provider.clientId,
      clientSecret: provider.clientSecret,
      redirectUri: REDIRECT,
      link: { sub: "unused", userId: randomUUID() },
    },
    { fetch: provider.fetch },
  );
}

/** Start, sign in at the fake as `sub`, and redeem the code the callback brings. */
async function signIn(sub = "sub-1", change: { verifier?: string } = {}) {
  const flow = newFlow(Date.now());
  const url = await client.authorizationUrl(flow);
  const back = fake.authorize(url, sub);
  return client.redeem({
    code: back.get("code") ?? "",
    verifier: change.verifier ?? flow.verifier,
    nonce: flow.nonce,
  });
}

describe("the authorization request", () => {
  it("is built from discovery: code, the client, the exact redirect URI, scope openid, state, nonce and S256", async () => {
    const flow = newFlow(Date.now());
    const url = new URL(await client.authorizationUrl(flow));
    expect(`${url.origin}${url.pathname}`).toBe(
      "https://auth.myauth.test/api/auth/oauth2/authorize",
    );
    expect(Object.fromEntries(url.searchParams)).toEqual({
      response_type: "code",
      client_id: fake.clientId,
      redirect_uri: REDIRECT,
      scope: "openid",
      state: flow.state,
      nonce: flow.nonce,
      code_challenge: createHash("sha256").update(flow.verifier).digest("base64url"),
      code_challenge_method: "S256",
    });
    expect(fake.requests.map((r) => `${r.method} ${r.url}`)).toEqual([
      "GET https://auth.myauth.test/api/auth/.well-known/openid-configuration",
    ]);
  });

  it("refuses a discovery document whose issuer is not exactly the configured one", async () => {
    for (const other of [
      `${fake.issuer}/`,
      fake.issuer.toUpperCase(),
      "https://auth.myauth.test/api",
      "https://other.test/api/auth",
    ]) {
      fake.discoveryIssuer = other;
      const fresh = clientFor(fake);
      await expect(fresh.authorizationUrl(newFlow(Date.now())), other).rejects.toThrow(/issuer/);
    }
  });

  it("refuses a discovery document that names its endpoints on another origin", async () => {
    fake.endpointsOrigin = "https://elsewhere.myauth.test";
    await expect(client.authorizationUrl(newFlow(Date.now()))).rejects.toThrow(/endpoint/);
  });
});

describe("redeeming the code", () => {
  it("answers the person's sub after the token request (client_secret_basic, PKCE verifier), the ID token checks and UserInfo", async () => {
    const result = await signIn("sub-7");
    expect(result).toEqual({ ok: true, sub: "sub-7" });
    const token = fake.requests.find((r) => r.url.endsWith("/oauth2/token"));
    expect(token?.method).toBe("POST");
    expect(token?.authorization).toBe(
      `Basic ${Buffer.from(`${fake.clientId}:${fake.clientSecret}`).toString("base64")}`,
    );
    const form = new URLSearchParams(token?.body);
    expect([...form.keys()].sort()).toEqual([
      "code",
      "code_verifier",
      "grant_type",
      "redirect_uri",
    ]);
    expect(form.get("grant_type")).toBe("authorization_code");
    expect(form.get("redirect_uri")).toBe(REDIRECT);
    // The secret never travels in the body.
    expect(token?.body).not.toContain(fake.clientSecret);
    const userinfo = fake.requests.find((r) => r.url.endsWith("/oauth2/userinfo"));
    expect(userinfo?.authorization).toMatch(/^Bearer /);
    expect(fake.requests.some((r) => r.url.endsWith("/api/auth/jwks"))).toBe(true);
  });

  it("a code for another PKCE verifier: MyAuth refuses it, and so does the client", async () => {
    expect(await signIn("sub-1", { verifier: newFlow(Date.now()).verifier })).toEqual({
      ok: false,
      reason: "provider",
    });
  });

  it("an ID token of another issuer, for another audience, with a bad signature or past its expiry is refused", async () => {
    const cases = [
      { iss: "https://other.test/api/auth" },
      { aud: "another-client" },
      { aud: ["another-client", "a-third"] },
      { foreignKey: true },
      { expIn: -120 },
      { omit: ["exp"] },
      { omit: ["sub"] },
    ];
    for (const change of cases) {
      fake.idToken = change;
      expect(await signIn(), JSON.stringify(change)).toEqual({ ok: false, reason: "token" });
    }
  });

  it("an ID token with another nonce, or none, is refused", async () => {
    fake.idToken = { nonce: "another-nonce" };
    expect(await signIn()).toEqual({ ok: false, reason: "nonce" });
    fake.idToken = { omit: ["nonce"] };
    expect(await signIn()).toEqual({ ok: false, reason: "token" });
  });

  it("an audience array is accepted only when it names this client and azp says so", async () => {
    fake.idToken = { aud: [fake.clientId, "other"], azp: fake.clientId };
    expect(await signIn("sub-2")).toEqual({ ok: true, sub: "sub-2" });
    fake.idToken = { aud: [fake.clientId, "other"] };
    expect(await signIn()).toEqual({ ok: false, reason: "token" });
  });

  it("UserInfo naming another sub refuses the sign-in (guide step 6)", async () => {
    fake.userinfoSub = "someone-else";
    expect(await signIn("sub-1")).toEqual({ ok: false, reason: "userinfo" });
  });

  it("a token endpoint that is down, or a code used twice, is a refusal by the provider", async () => {
    fake.tokenDown = true;
    expect(await signIn()).toEqual({ ok: false, reason: "provider" });
    fake.tokenDown = false;
    const flow = newFlow(Date.now());
    const back = fake.authorize(await client.authorizationUrl(flow), "sub-1");
    const code = back.get("code") ?? "";
    expect(await client.redeem({ code, verifier: flow.verifier, nonce: flow.nonce })).toEqual({
      ok: true,
      sub: "sub-1",
    });
    expect(await client.redeem({ code, verifier: flow.verifier, nonce: flow.nonce })).toEqual({
      ok: false,
      reason: "provider",
    });
  });
});
