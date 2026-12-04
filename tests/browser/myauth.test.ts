// D-86 point 10.5 (the MyAuth demonstration branch): the return from MyAuth
// in Chromium. The return is a top-level GET from another site: the flow
// cookie (Lax) goes with it, the session cookie (Strict) would not. The
// callback sets the session cookie and answers a page of MyKey's own origin
// that sends the browser on; that navigation starts on MyKey's page, so the
// Strict cookie goes with it and the workspace shows MyKey's own TOTP step.
// A refused callback shows one generic text. MyAuth is the guide-built
// stand-in (tests/harness/myauth-fake.ts); the API and its stores are real.
import { codeAt, stepAt } from "@mykey/auth";
import { FLOW_COOKIE, type MyAuthSettings } from "@mykey/auth/myauth";
import { randomUUID } from "node:crypto";
import type { Page } from "playwright";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { TEST_ORIGIN } from "../harness/api.ts";
import { fakeMyAuth, type FakeMyAuth } from "../harness/myauth-fake.ts";
import { startWeb, type Web, type WebSession } from "../harness/web.ts";

let web: Web;
let fake: FakeMyAuth;
const SUB = `sub-${randomUUID()}`;

beforeAll(async () => {
  fake = await fakeMyAuth({ redirectUri: `${TEST_ORIGIN}/v1/auth/myauth/callback` });
  const settings: MyAuthSettings = {
    issuer: fake.issuer,
    clientId: fake.clientId,
    clientSecret: fake.clientSecret,
    redirectUri: `${TEST_ORIGIN}/v1/auth/myauth/callback`,
    link: { sub: SUB, userId: randomUUID() },
  };
  web = await startWeb({ myauth: { settings, fetch: fake.fetch } });
  settings.link.userId = web.tenants.userId("ownerA");
}, 300_000);

afterAll(async () => {
  await web.close();
});

beforeEach(async () => {
  await web.api.superuser.query("DELETE FROM app.rate_limit");
});

const heading = (page: Page, name: string) => page.getByRole("heading", { name, level: 1 });

/**
 * The browser's part up to MyAuth: the start route in the browser, which keeps
 * the flow cookie from the 302. The redirect's target is not routed by the
 * harness (Playwright routes no redirect), and MyAuth's stand-in has no
 * address, so the navigation fails there; its URL is in the request list.
 * Then the person signs in at the stand-in, which answers the callback's query.
 */
async function startAt(session: WebSession): Promise<URLSearchParams> {
  const before = session.requested.length;
  // A tab of its own, which ends on the browser's error page; the cookie jar is the context's.
  const tab = await session.context.newPage();
  await tab.goto(`${TEST_ORIGIN}/v1/auth/myauth/start`).catch(() => undefined);
  await tab.close();
  const authorization = session.requested
    .slice(before)
    .find((url) => url.startsWith(new URL(fake.issuer).origin));
  if (authorization === undefined) throw new Error("the start did not lead to MyAuth");
  const cookies = await session.context.cookies(TEST_ORIGIN);
  expect(cookies.find((cookie) => cookie.name === FLOW_COOKIE)?.sameSite).toBe("Lax");
  return fake.authorize(authorization, SUB);
}

/** A top-level GET from another site: a link on a page of no origin of ours. */
async function returnFromMyAuth(session: WebSession, query: URLSearchParams): Promise<void> {
  const target = `${TEST_ORIGIN}/v1/auth/myauth/callback?${query.toString()}`;
  await session.page.setContent(`<a id="back" href="${target.replaceAll("&", "&amp;")}">back</a>`);
  await session.page.click("#back");
}

describe("sign-in with MyAuth in the browser (D-86 point 10.5)", () => {
  it("the sign-in page offers MyAuth, and its link is the start route", async () => {
    const session = await web.anonymous();
    try {
      await session.page.goto(`${TEST_ORIGIN}/sign-in`);
      const link = session.page.getByRole("link", { name: "Sign in with MyAuth" });
      await link.waitFor();
      expect(await link.getAttribute("href")).toBe("/v1/auth/myauth/start");
      expect(await session.violations()).toEqual([]);
    } finally {
      await session.close();
    }
  });

  it("the return lands on MyKey's page, which sends the browser on to MyKey's own TOTP step", async () => {
    const session = await web.anonymous();
    try {
      const query = await startAt(session);
      await returnFromMyAuth(session, query);
      await heading(session.page, "Enter your code").waitFor();
      expect(session.path()).toBe("/");
      const cookies = await session.context.cookies(TEST_ORIGIN);
      expect(cookies.some((cookie) => cookie.name === FLOW_COOKIE)).toBe(false);
      const sessionCookie = cookies.find(
        (cookie) => cookie.name === "__Secure-better-auth.session_token",
      );
      expect(sessionCookie?.sameSite).toBe("Strict");
      // MyKey's own second factor completes the sign-in.
      const seed = web.tenants.credentials("ownerA").seed;
      const now = stepAt(new Date());
      await session.page.getByLabel("Code from your authenticator app").fill(codeAt(seed, now + 1));
      await session.page.getByRole("button", { name: "Verify" }).click();
      await heading(session.page, "Enter your code").waitFor({ state: "detached" });
      // Home of a complete session leads to the owner's organization.
      await session.page.waitForURL(`${TEST_ORIGIN}/o/${web.tenants.a.organizationId}`);
      expect(await session.violations()).toEqual([]);
    } finally {
      await session.close();
    }
  });

  it("a refused return shows one generic text and leads back to the sign-in page", async () => {
    const session = await web.anonymous();
    try {
      const query = await startAt(session);
      query.set("state", "not-the-state-of-this-browser-000000000000000");
      await returnFromMyAuth(session, query);
      await session.page.getByText("Sign-in with MyAuth did not complete.").waitFor();
      expect(new URL(session.page.url()).pathname).toBe("/v1/auth/myauth/callback");
      const cookies = await session.context.cookies(TEST_ORIGIN);
      expect(cookies.some((cookie) => cookie.name === FLOW_COOKIE)).toBe(false);
      expect(cookies.some((cookie) => cookie.name === "__Secure-better-auth.session_token")).toBe(
        false,
      );
      await session.page.getByRole("link", { name: "Back to the sign-in page" }).click();
      await heading(session.page, "Sign in").waitFor();
    } finally {
      await session.close();
    }
  });
});
