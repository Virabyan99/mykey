// D-86 point 6: the flow cookie of a sign-in with MyAuth. It holds the
// state, the nonce and the PKCE verifier of one sign-in, signed with the
// current key of the `cookie` ring under its own label, and lives 600 s.
import { createHmac, randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { ephemeralKeys } from "@mykey/auth";
import {
  FLOW_COOKIE,
  FLOW_LABEL,
  FLOW_SECONDS,
  flowCookie,
  flowCookieDeleted,
  newFlow,
  openFlow,
  sealFlow,
} from "@mykey/auth/myauth";

const keys = ephemeralKeys();
const at = 1_800_000_000_000;

const header = (value: string): Headers => new Headers({ cookie: `${FLOW_COOKIE}=${value}` });

describe("the flow cookie (D-86 point 6)", () => {
  it("has the name and attributes D-86 fixes, and a deletion with the same attributes", () => {
    expect(FLOW_COOKIE).toBe("__Host-mykey-myauth-flow");
    expect(FLOW_LABEL).toBe("mykey:myauth-flow:v1");
    expect(FLOW_SECONDS).toBe(600);
    const set = flowCookie("abc");
    expect(set).toBe(
      "__Host-mykey-myauth-flow=abc; Max-Age=600; Path=/; HttpOnly; Secure; SameSite=Lax",
    );
    expect(flowCookieDeleted()).toBe(
      "__Host-mykey-myauth-flow=; Max-Age=0; Path=/; HttpOnly; Secure; SameSite=Lax",
    );
  });

  it("a new flow has a random state, nonce and verifier of 32 bytes each", () => {
    const one = newFlow(at);
    const two = newFlow(at);
    for (const value of [one.state, one.nonce, one.verifier]) {
      expect(Buffer.from(value, "base64url")).toHaveLength(32);
    }
    expect(new Set([one.state, one.nonce, one.verifier, two.state, two.nonce]).size).toBe(5);
    expect(one.issuedAt).toBe(at);
  });

  it("opens what it sealed, within 600 s", () => {
    const flow = newFlow(at);
    const sealed = sealFlow(keys, flow);
    expect(openFlow(keys, header(sealed), at + 599_000)).toEqual(flow);
  });

  it("refuses a cookie that is missing, expired, altered, unsigned or signed under another key or label", () => {
    const flow = newFlow(at);
    const sealed = sealFlow(keys, flow);
    expect(openFlow(keys, new Headers(), at)).toBeNull();
    expect(openFlow(keys, header(sealed), at + 600_000)).toBeNull();
    // A cookie from the future (another clock) is not accepted either.
    expect(openFlow(keys, header(sealed), at - 60_000)).toBeNull();
    const [payload = "", mac = ""] = sealed.split(".");
    const altered = Buffer.from(payload, "base64url").toString("utf8").replace(flow.state, "x");
    expect(
      openFlow(keys, header(`${Buffer.from(altered).toString("base64url")}.${mac}`), at),
    ).toBeNull();
    expect(openFlow(keys, header(payload), at)).toBeNull();
    expect(openFlow(ephemeralKeys(), header(sealed), at)).toBeNull();
    const cookieKey = Buffer.from(keys.cookieSecret, "base64url");
    const otherLabel = createHmac("sha256", cookieKey)
      .update("mykey:other:v1\u0000")
      .update(payload)
      .digest("base64url");
    expect(openFlow(keys, header(`${payload}.${otherLabel}`), at)).toBeNull();
    expect(openFlow(keys, header(randomBytes(40).toString("base64url")), at)).toBeNull();
  });

  it("reads only its own cookie among others", () => {
    const flow = newFlow(at);
    const headers = new Headers({
      cookie: `a=1; ${FLOW_COOKIE}=${sealFlow(keys, flow)}; __Secure-better-auth.session_token=x`,
    });
    expect(openFlow(keys, headers, at)).toEqual(flow);
  });
});
