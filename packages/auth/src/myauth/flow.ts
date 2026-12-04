// D-86 point 6: the flow cookie of one sign-in with MyAuth.
//
// It holds the `state`, the `nonce` and the PKCE verifier, and the time it was
// made. The value is `base64url(JSON) "." base64url(MAC)`, where MAC is
// HMAC-SHA-256 under the current key of the `cookie` ring over
// `mykey:myauth-flow:v1` ‖ 0x00 ‖ the payload text: signed, not encrypted.
// The values are no secret from the browser that holds them; a value of
// another browser is no use without that browser's code (point 10.3).
//
// `__Host-`, Secure, HttpOnly, SameSite=Lax (the session cookie is Strict and
// is not sent on the return from MyAuth: point 6), Path=/, 600 s. The
// callback deletes it on every answer.
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { AuthKeys } from "../keys.ts";

export const FLOW_COOKIE = "__Host-mykey-myauth-flow";
export const FLOW_LABEL = "mykey:myauth-flow:v1";
/** MyAuth's own limit for a sign-in (guide: "600 seconds from your redirect"). */
export const FLOW_SECONDS = 600;

export interface Flow {
  state: string;
  nonce: string;
  verifier: string;
  /** Milliseconds since the epoch. */
  issuedAt: number;
}

const ATTRIBUTES = "Path=/; HttpOnly; Secure; SameSite=Lax";

/** The Set-Cookie of a new flow. */
export function flowCookie(value: string): string {
  return `${FLOW_COOKIE}=${value}; Max-Age=${String(FLOW_SECONDS)}; ${ATTRIBUTES}`;
}

/** The Set-Cookie that deletes the flow cookie: the same attributes, Max-Age=0. */
export function flowCookieDeleted(): string {
  return `${FLOW_COOKIE}=; Max-Age=0; ${ATTRIBUTES}`;
}

const random = (): string => randomBytes(32).toString("base64url");

export function newFlow(now: number): Flow {
  return { state: random(), nonce: random(), verifier: random(), issuedAt: now };
}

function mac(keys: Pick<AuthKeys, "cookieSecret">, payload: string): Buffer {
  return createHmac("sha256", Buffer.from(keys.cookieSecret, "base64url"))
    .update(`${FLOW_LABEL}\u0000`, "utf8")
    .update(payload, "utf8")
    .digest();
}

export function sealFlow(keys: Pick<AuthKeys, "cookieSecret">, flow: Flow): string {
  const payload = Buffer.from(
    JSON.stringify({ s: flow.state, n: flow.nonce, v: flow.verifier, t: flow.issuedAt }),
    "utf8",
  ).toString("base64url");
  return `${payload}.${mac(keys, payload).toString("base64url")}`;
}

/** The value of the flow cookie among the request's cookies, or null. */
function cookieValue(headers: Headers): string | null {
  for (const pair of (headers.get("cookie") ?? "").split(";")) {
    const at = pair.indexOf("=");
    if (at === -1) continue;
    if (pair.slice(0, at).trim() === FLOW_COOKIE) return pair.slice(at + 1).trim();
  }
  return null;
}

const TOKEN = /^[A-Za-z0-9_-]{43}$/;

/** The flow of the request's cookie, or null when it is missing, altered, foreign or not of the last 600 s. */
export function openFlow(
  keys: Pick<AuthKeys, "cookieSecret">,
  headers: Headers,
  now: number,
): Flow | null {
  const value = cookieValue(headers);
  if (value === null) return null;
  const parts = value.split(".");
  if (parts.length !== 2) return null;
  const [payload = "", signature = ""] = parts;
  const given = Buffer.from(signature, "base64url");
  const expected = mac(keys, payload);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const { s, n, v, t } = parsed as Record<string, unknown>;
  if (typeof s !== "string" || typeof n !== "string" || typeof v !== "string") return null;
  if (typeof t !== "number" || !Number.isSafeInteger(t)) return null;
  if (!TOKEN.test(s) || !TOKEN.test(n) || !TOKEN.test(v)) return null;
  // Made by this API (one clock): not from the future, not older than 600 s.
  if (t > now + 1000 || now - t >= FLOW_SECONDS * 1000) return null;
  return { state: s, nonce: n, verifier: v, issuedAt: t };
}
