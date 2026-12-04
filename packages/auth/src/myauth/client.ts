// D-86 point 8: the API as a client of MyAuth, written from MyAuth's public
// guide (https://auth.nomiauth.com/guide.md, "Issuer and discovery" and "Web
// application sign-in") and nothing else. With `jose`, already pinned; no
// OpenID Connect library is added (the questions this left open are in the
// run note's guide-gap list).
//
// - Discovery: `{issuer}/.well-known/openid-configuration`; its `issuer` must
//   equal the setting exactly. Every endpoint is taken from it, and must be on
//   the issuer's origin: the API's one way out is to that address (point 4).
// - Start: `response_type=code`, the client, the exact redirect URI,
//   `scope=openid`, `state`, `nonce`, `code_challenge` (S256).
// - Token request: `grant_type=authorization_code`, the code, the redirect URI
//   and the verifier, with `Authorization: Basic base64(client_id:client_secret)`.
// - ID token: ES256, the JWKS key its `kid` names; `iss`, `aud`, `exp`, `nonce`.
// - UserInfo with the access token: its `sub` must equal the ID token's.
//
// Nothing here logs or returns a code, a token or the secret.
import { createHash } from "node:crypto";
import {
  createRemoteJWKSet,
  customFetch,
  errors as joseErrors,
  jwtVerify,
  type JWTPayload,
} from "jose";
import type { Flow } from "./flow.ts";
import type { MyAuthSettings } from "./settings.ts";

/** Why a code was not turned into a person; the audit row's reason. */
export type RedeemFailure = "provider" | "token" | "nonce" | "userinfo";

export type RedeemResult = { ok: true; sub: string } | { ok: false; reason: RedeemFailure };

export interface MyAuthClient {
  /** The authorization endpoint's URL for this flow. Throws MyAuthUnavailable when discovery fails. */
  authorizationUrl(flow: Flow): Promise<string>;
  redeem(input: { code: string; verifier: string; nonce: string }): Promise<RedeemResult>;
}

/** MyAuth could not be asked, or answered something the guide does not describe. */
export class MyAuthUnavailable extends Error {
  constructor(what: string) {
    super(`MyAuth: ${what}`);
    this.name = "MyAuthUnavailable";
  }
}

export interface MyAuthClientOptions {
  /** Tests give a stand-in; the API uses the platform's fetch (public CAs, the name in the URL). */
  fetch?: typeof fetch;
  /** Per call to MyAuth. */
  timeoutMs?: number;
  /** How long a discovery document is used before it is read again. */
  discoveryMaxAgeMs?: number;
}

interface Discovery {
  authorization: string;
  token: string;
  jwks: string;
  userinfo: string;
}

/** Leeway on `exp` and `iat` for the two clocks (the guide names none). */
export const CLOCK_TOLERANCE_SECONDS = 60;

const s256 = (verifier: string): string =>
  createHash("sha256").update(verifier, "ascii").digest("base64url");

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export function createMyAuthClient(
  settings: MyAuthSettings,
  options: MyAuthClientOptions = {},
): MyAuthClient {
  const fetchImpl = options.fetch ?? fetch;
  const timeoutMs = options.timeoutMs ?? 5000;
  const maxAge = options.discoveryMaxAgeMs ?? 10 * 60_000;
  const origin = new URL(settings.issuer).origin;
  let cached: { at: number; value: Discovery } | null = null;
  let keySet: { uri: string; get: ReturnType<typeof createRemoteJWKSet> } | null = null;

  const call = async (url: string, init: RequestInit = {}): Promise<Response> => {
    try {
      return await fetchImpl(url, {
        ...init,
        redirect: "error",
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      throw new MyAuthUnavailable("no answer");
    }
  };

  const json = async (response: Response): Promise<Record<string, unknown>> => {
    const type = (response.headers.get("content-type") ?? "").toLowerCase();
    if (!type.startsWith("application/json")) throw new MyAuthUnavailable("not JSON");
    let value: unknown;
    try {
      value = await response.json();
    } catch {
      throw new MyAuthUnavailable("not JSON");
    }
    if (!isObject(value)) throw new MyAuthUnavailable("not a JSON object");
    return value;
  };

  const endpoint = (document: Record<string, unknown>, name: string): string => {
    const value = document[name];
    if (typeof value !== "string") throw new MyAuthUnavailable(`discovery: no ${name}`);
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      throw new MyAuthUnavailable(`discovery: ${name} is not a URL`);
    }
    if (url.protocol !== "https:" || url.origin !== origin) {
      throw new MyAuthUnavailable(`discovery: endpoint ${name} is not on the issuer's origin`);
    }
    return value;
  };

  /** The guide's lists, where discovery states them, must hold what this client uses. */
  const offers = (document: Record<string, unknown>, name: string, wanted: string): void => {
    const list = document[name];
    if (list === undefined) return;
    if (!Array.isArray(list) || !list.includes(wanted)) {
      throw new MyAuthUnavailable(`discovery: ${name} lacks ${wanted}`);
    }
  };

  const discover = async (): Promise<Discovery> => {
    if (cached !== null && Date.now() - cached.at < maxAge) return cached.value;
    const response = await call(`${settings.issuer}/.well-known/openid-configuration`);
    if (response.status !== 200) throw new MyAuthUnavailable("discovery answered no document");
    const document = await json(response);
    // Character for character: no normalising of case, slashes or ports.
    if (document.issuer !== settings.issuer) {
      throw new MyAuthUnavailable("discovery names another issuer");
    }
    offers(document, "response_types_supported", "code");
    offers(document, "code_challenge_methods_supported", "S256");
    offers(document, "token_endpoint_auth_methods_supported", "client_secret_basic");
    offers(document, "id_token_signing_alg_values_supported", "ES256");
    const value: Discovery = {
      authorization: endpoint(document, "authorization_endpoint"),
      token: endpoint(document, "token_endpoint"),
      jwks: endpoint(document, "jwks_uri"),
      userinfo: endpoint(document, "userinfo_endpoint"),
    };
    cached = { at: Date.now(), value };
    return value;
  };

  const keys = (uri: string): ReturnType<typeof createRemoteJWKSet> => {
    if (keySet?.uri !== uri) {
      keySet = {
        uri,
        get: createRemoteJWKSet(new URL(uri), {
          timeoutDuration: timeoutMs,
          // An unknown kid fetches the set again, at most every 30 s.
          cooldownDuration: 30_000,
          cacheMaxAge: maxAge,
          [customFetch]: (url, init) => fetchImpl(url, { ...init, redirect: "error" }),
        }),
      };
    }
    return keySet.get;
  };

  /** The audience rule of OpenID Connect Core 3.1.3.7: this client, and azp when there are others. */
  const forThisClient = (payload: JWTPayload): boolean => {
    const { aud } = payload;
    if (typeof aud === "string") return aud === settings.clientId;
    if (!Array.isArray(aud) || !aud.includes(settings.clientId)) return false;
    return aud.length === 1 || payload.azp === settings.clientId;
  };

  return {
    async authorizationUrl(flow) {
      const url = new URL((await discover()).authorization);
      url.searchParams.set("response_type", "code");
      url.searchParams.set("client_id", settings.clientId);
      url.searchParams.set("redirect_uri", settings.redirectUri);
      url.searchParams.set("scope", "openid");
      url.searchParams.set("state", flow.state);
      url.searchParams.set("nonce", flow.nonce);
      url.searchParams.set("code_challenge", s256(flow.verifier));
      url.searchParams.set("code_challenge_method", "S256");
      return url.toString();
    },

    async redeem({ code, verifier, nonce }) {
      let found: Discovery;
      let tokens: Record<string, unknown>;
      try {
        found = await discover();
        // The guide's literal form: base64(client_id ":" client_secret).
        const basic = Buffer.from(`${settings.clientId}:${settings.clientSecret}`, "utf8");
        const response = await call(found.token, {
          method: "POST",
          headers: {
            authorization: `Basic ${basic.toString("base64")}`,
            "content-type": "application/x-www-form-urlencoded",
            accept: "application/json",
          },
          body: new URLSearchParams({
            grant_type: "authorization_code",
            code,
            redirect_uri: settings.redirectUri,
            code_verifier: verifier,
          }).toString(),
        });
        if (response.status !== 200) return { ok: false, reason: "provider" };
        tokens = await json(response);
      } catch (error) {
        if (error instanceof MyAuthUnavailable) return { ok: false, reason: "provider" };
        throw error;
      }
      const idToken = tokens.id_token;
      const accessToken = tokens.access_token;
      if (typeof idToken !== "string" || typeof accessToken !== "string") {
        return { ok: false, reason: "provider" };
      }

      let payload: JWTPayload;
      try {
        ({ payload } = await jwtVerify(idToken, keys(found.jwks), {
          issuer: settings.issuer,
          algorithms: ["ES256"],
          clockTolerance: CLOCK_TOLERANCE_SECONDS,
          requiredClaims: ["iss", "sub", "aud", "exp", "nonce"],
        }));
      } catch (error) {
        // The set could not be read: the provider's failure, not the token's.
        if (error instanceof joseErrors.JWKSTimeout) return { ok: false, reason: "provider" };
        if (error instanceof joseErrors.JOSEError) return { ok: false, reason: "token" };
        return { ok: false, reason: "provider" };
      }
      if (!forThisClient(payload)) return { ok: false, reason: "token" };
      const sub = payload.sub;
      if (typeof sub !== "string" || sub === "") return { ok: false, reason: "token" };
      if (payload.nonce !== nonce) return { ok: false, reason: "nonce" };

      // Guide step 6: UserInfo, whose sub must be the ID token's.
      try {
        const response = await call(found.userinfo, {
          headers: { authorization: `Bearer ${accessToken}`, accept: "application/json" },
        });
        if (response.status !== 200) return { ok: false, reason: "provider" };
        const info = await json(response);
        if (info.sub !== sub) return { ok: false, reason: "userinfo" };
      } catch (error) {
        if (error instanceof MyAuthUnavailable) return { ok: false, reason: "provider" };
        throw error;
      }
      return { ok: true, sub };
    },
  };
}
