// D-86: a stand-in for MyAuth, built from MyAuth's public guide only
// (https://auth.nomiauth.com/guide.md, read 4 Dec 2026): discovery at
// `{issuer}/.well-known/openid-configuration`, the JWKS, the authorization
// endpoint with S256 PKCE, the token endpoint with client_secret_basic, ES256
// ID tokens of 900 s that carry the nonce, opaque access tokens for UserInfo,
// and codes that work once for 600 s. It answers through a `fetch` function,
// so nothing listens on the network. It is not MyAuth: a test that passes
// against it says the API does what the guide asks, nothing about MyAuth.
import { createHash, randomBytes } from "node:crypto";
import { SignJWT, exportJWK, generateKeyPair, type JWTPayload } from "jose";

export const FAKE_ISSUER = "https://auth.myauth.test/api/auth";

/** What the next ID token changes, for the refusal tests. */
export interface IdTokenChange {
  iss?: string;
  aud?: string | string[];
  azp?: string;
  /** Seconds from now; default 900 (the guide's lifetime). */
  expIn?: number;
  nonce?: string;
  /** Signed with a key of the same kid that the JWKS does not hold. */
  foreignKey?: boolean;
  /** Claims left out. */
  omit?: readonly string[];
}

export interface FakeMyAuth {
  issuer: string;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  fetch: typeof fetch;
  /**
   * The person signs in and consents at `authorizationUrl`: the query MyAuth
   * sends the browser back with (code, state, iss). Throws where MyAuth would
   * show its own error page (a wrong client, redirect URI or PKCE method).
   */
  authorize(authorizationUrl: string, sub: string): URLSearchParams;
  /** Every request the API made, without secrets' values (the Authorization header is kept for one check). */
  requests: { method: string; url: string; authorization: string | null; body: string }[];
  /** Changes of the next ID tokens (until set back to {}). */
  idToken: IdTokenChange;
  /** Discovery answers this issuer instead of the real one. */
  discoveryIssuer: string | null;
  /** Discovery names its endpoints on this origin instead of the issuer's. */
  endpointsOrigin: string | null;
  /** UserInfo answers this sub instead of the token's. */
  userinfoSub: string | null;
  /** The token endpoint answers 503. */
  tokenDown: boolean;
}

const base64url = (bytes: Buffer): string => bytes.toString("base64url");
const s256 = (verifier: string): string =>
  base64url(createHash("sha256").update(verifier, "ascii").digest());

interface Grant {
  sub: string;
  nonce: string;
  challenge: string;
  redirectUri: string;
  issuedAt: number;
  used: boolean;
}

export async function fakeMyAuth(opts: {
  redirectUri: string;
  issuer?: string;
  clientId?: string;
  clientSecret?: string;
}): Promise<FakeMyAuth> {
  const issuer = opts.issuer ?? FAKE_ISSUER;
  const origin = new URL(issuer).origin;
  const clientId = opts.clientId ?? `client-${base64url(randomBytes(6))}`;
  const clientSecret = opts.clientSecret ?? base64url(randomBytes(24));
  const kid = base64url(randomBytes(8));
  const { privateKey, publicKey } = await generateKeyPair("ES256", { extractable: true });
  const foreign = await generateKeyPair("ES256");
  const publicJwk = { ...(await exportJWK(publicKey)), kid, alg: "ES256" };
  const grants = new Map<string, Grant>();
  const accessTokens = new Map<string, string>();

  const fake: FakeMyAuth = {
    issuer,
    clientId,
    clientSecret,
    redirectUri: opts.redirectUri,
    requests: [],
    idToken: {},
    discoveryIssuer: null,
    endpointsOrigin: null,
    userinfoSub: null,
    tokenDown: false,
    authorize(authorizationUrl, sub) {
      const url = new URL(authorizationUrl);
      const at = fake.endpointsOrigin ?? origin;
      if (`${url.origin}${url.pathname}` !== `${at}/api/auth/oauth2/authorize`) {
        throw new Error("not the authorization endpoint");
      }
      const q = url.searchParams;
      if (q.get("response_type") !== "code") throw new Error("response_type");
      if (q.get("client_id") !== clientId) throw new Error("client_id");
      if (q.get("redirect_uri") !== opts.redirectUri) throw new Error("redirect_uri");
      const scopes = (q.get("scope") ?? "").split(" ");
      if (
        !scopes.includes("openid") ||
        scopes.some((s) => !["openid", "profile", "email"].includes(s))
      ) {
        throw new Error("scope");
      }
      if (q.get("code_challenge_method") !== "S256") throw new Error("PKCE S256 only");
      const challenge = q.get("code_challenge") ?? "";
      const state = q.get("state") ?? "";
      if (challenge === "" || state === "") throw new Error("challenge and state");
      const code = base64url(randomBytes(32));
      grants.set(code, {
        sub,
        nonce: q.get("nonce") ?? "",
        challenge,
        redirectUri: opts.redirectUri,
        issuedAt: Date.now(),
        used: false,
      });
      return new URLSearchParams({ code, state, iss: issuer });
    },
    fetch: async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const request = new Request(input, init);
      const url = new URL(request.url);
      const body = request.method === "POST" ? await request.text() : "";
      fake.requests.push({
        method: request.method,
        url: url.toString(),
        authorization: request.headers.get("authorization"),
        body,
      });
      const json = (status: number, value: unknown): Response =>
        new Response(JSON.stringify(value), {
          status,
          headers: { "content-type": "application/json" },
        });
      if (url.origin !== origin && url.origin !== fake.endpointsOrigin) {
        throw new TypeError("fetch failed");
      }
      const path = url.pathname;
      const at = fake.endpointsOrigin ?? origin;
      if (request.method === "GET" && path === "/api/auth/.well-known/openid-configuration") {
        return json(200, {
          issuer: fake.discoveryIssuer ?? issuer,
          authorization_endpoint: `${at}/api/auth/oauth2/authorize`,
          token_endpoint: `${at}/api/auth/oauth2/token`,
          jwks_uri: `${at}/api/auth/jwks`,
          userinfo_endpoint: `${at}/api/auth/oauth2/userinfo`,
          response_types_supported: ["code"],
          response_modes_supported: ["query"],
          grant_types_supported: ["authorization_code", "client_credentials"],
          token_endpoint_auth_methods_supported: ["client_secret_basic", "client_secret_post"],
          code_challenge_methods_supported: ["S256"],
          authorization_response_iss_parameter_supported: true,
          id_token_signing_alg_values_supported: ["ES256"],
          subject_types_supported: ["public"],
          scopes_supported: ["openid", "profile", "email"],
        });
      }
      if (request.method === "GET" && path === "/api/auth/jwks") {
        return json(200, { keys: [publicJwk] });
      }
      if (request.method === "POST" && path === "/api/auth/oauth2/token") {
        if (fake.tokenDown) return json(503, { error: "temporarily_unavailable" });
        const expected = `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString("base64")}`;
        if (request.headers.get("authorization") !== expected) {
          return json(401, { error: "invalid_client" });
        }
        const form = new URLSearchParams(body);
        if (form.get("grant_type") !== "authorization_code") {
          return json(400, { error: "unsupported_grant_type" });
        }
        const code = form.get("code") ?? "";
        const grant = grants.get(code);
        const verifier = form.get("code_verifier") ?? "";
        if (
          grant === undefined ||
          grant.used ||
          Date.now() - grant.issuedAt > 600_000 ||
          form.get("redirect_uri") !== grant.redirectUri ||
          s256(verifier) !== grant.challenge
        ) {
          if (grant !== undefined) grant.used = true;
          return json(400, { error: "invalid_grant" });
        }
        grant.used = true;
        const accessToken = base64url(randomBytes(32));
        accessTokens.set(accessToken, grant.sub);
        const change = fake.idToken;
        const now = Math.floor(Date.now() / 1000);
        const omitted = new Set(change.omit ?? []);
        const claims: JWTPayload = Object.fromEntries(
          Object.entries({
            iss: change.iss ?? issuer,
            aud: change.aud ?? clientId,
            sub: grant.sub,
            iat: now,
            exp: now + (change.expIn ?? 900),
            nonce: change.nonce ?? grant.nonce,
            ...(change.azp === undefined ? {} : { azp: change.azp }),
          }).filter(([name]) => !omitted.has(name)),
        );
        const idToken = await new SignJWT(claims)
          .setProtectedHeader({ alg: "ES256", kid, typ: "JWT" })
          .sign(change.foreignKey === true ? foreign.privateKey : privateKey);
        return json(200, {
          access_token: accessToken,
          token_type: "Bearer",
          expires_in: 300,
          id_token: idToken,
          scope: "openid",
        });
      }
      if (request.method === "GET" && path === "/api/auth/oauth2/userinfo") {
        const bearer = /^Bearer (.+)$/.exec(request.headers.get("authorization") ?? "")?.[1];
        const sub = bearer === undefined ? undefined : accessTokens.get(bearer);
        if (sub === undefined) return json(401, { error: "invalid_token" });
        return json(200, { sub: fake.userinfoSub ?? sub });
      }
      return json(404, { error: "not_found" });
    },
  };
  return fake;
}
