// D-86 (the MyAuth demonstration branch, never merged): sign-in with MyAuth
// on staging. Mounted only when the issuer setting is set (app.ts); otherwise
// both routes end in the terminal 404.
//
// auth.myauth.start sets the flow cookie and redirects to MyAuth. It keeps no
// server state, makes no session and writes no audit row (point 10.2).
//
// auth.myauth.callback, in this order (points 5, 6, 8, 10):
//   the sign-in throttle of the source (before MyAuth is asked) → the flow
//   cookie → `state` → the callback's `iss` → an `error` from MyAuth → the
//   code redeemed (token request, ID token, UserInfo) → the linked `sub` →
//   the hand-over of the password step → a page of MyKey's own origin.
// Every refusal is one generic page; the reason goes to the audit row only.
// app.ts deletes the flow cookie on every answer of this path, whatever
// answered it.
import { AuditUnavailable, appendAudit } from "@mykey/audit";
import { recordMyAuthFailure, signInWithMyAuth, type MyAuthFailure } from "@mykey/auth";
import { flowCookie, newFlow, openFlow, sealFlow } from "@mykey/auth/myauth";
import {
  ApiError,
  type ApiContext,
  type AppDeps,
  type Handler,
  type HandlerResult,
} from "../pipeline/context.ts";

/** The policy of the two pages: nothing but the page itself; a meta refresh is not a fetch. */
const PAGE_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  "content-security-policy":
    "default-src 'none'; style-src 'none'; img-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "x-frame-options": "DENY",
});

const HTML = "text/html; charset=utf-8";

function page(title: string, body: string, refresh: boolean): Uint8Array {
  return Buffer.from(
    [
      "<!doctype html>",
      '<html lang="en">',
      "<head>",
      '<meta charset="utf-8">',
      '<meta name="robots" content="noindex">',
      ...(refresh ? ['<meta http-equiv="refresh" content="0; url=/">'] : []),
      `<title>${title}</title>`,
      "</head>",
      "<body>",
      body,
      "</body>",
      "</html>",
      "",
    ].join("\n"),
    "utf8",
  );
}

/** Success: the browser goes on to the workspace from MyKey's own page, so the Strict cookie is sent (point 10.5). */
const SIGNED_IN = page(
  "MyKey",
  '<p>MyAuth confirmed who you are. MyKey asks for a code from your authenticator next.</p>\n<p><a href="/">Continue to MyKey</a></p>',
  true,
);

/** Every refusal: one text, no reason. */
const FAILED = page(
  "MyKey",
  '<p>Sign-in with MyAuth did not complete.</p>\n<p><a href="/">Back to the sign-in page</a></p>',
  false,
);

const failure = (): HandlerResult => ({
  status: 403,
  body: null,
  raw: { bytes: FAILED, contentType: HTML },
  headers: { ...PAGE_HEADERS },
});

function moduleOf(deps: AppDeps): {
  myauth: NonNullable<AppDeps["myauth"]>;
  auth: NonNullable<AppDeps["auth"]>;
} {
  if (deps.myauth === undefined || deps.auth === undefined) throw new ApiError("not_found");
  return { myauth: deps.myauth, auth: deps.auth };
}

export const myauthStartHandler: Handler = async (_ctx, deps) => {
  const { myauth, auth } = moduleOf(deps);
  const flow = newFlow(Date.now());
  let location: string;
  try {
    location = await myauth.client.authorizationUrl(flow);
  } catch {
    throw new ApiError("dependency_unavailable", "myauth");
  }
  return {
    status: 302,
    body: null,
    raw: {
      bytes: page("MyKey", '<p><a href="/">Back to MyKey</a></p>', false),
      contentType: HTML,
    },
    headers: {
      ...PAGE_HEADERS,
      location,
      "set-cookie": flowCookie(sealFlow(auth.keys, flow)),
    },
  };
};

interface CallbackQuery {
  code?: string;
  state?: string;
  iss?: string;
  error?: string;
}

async function callback(ctx: ApiContext, deps: AppDeps): Promise<HandlerResult> {
  const { myauth, auth } = moduleOf(deps);
  const headers = ctx.headers ?? new Headers();
  const refuse = async (reason: MyAuthFailure): Promise<HandlerResult> => {
    await recordMyAuthFailure(deps.pool, reason, null, ctx.requestId);
    return failure();
  };

  // Point 10.1: the source's sign-in budget, shared with the password step;
  // over it, MyAuth is not asked.
  const admission = await auth.throttle.admit("password", { source: ctx.source, account: null });
  if (!admission.allowed) {
    await appendAudit(deps.pool, {
      action: "auth.throttled",
      actor: { kind: "anonymous", id: null },
      source: "api",
      organizationId: null,
      target: null,
      outcome: "denied",
      requestId: ctx.requestId,
      operationId: null,
      details: { phase: "password" },
    });
    return failure();
  }

  const flow = openFlow(auth.keys, headers, Date.now());
  if (flow === null) return refuse("flow");
  const query = (ctx.query ?? {}) as CallbackQuery;
  if (query.state !== flow.state) return refuse("state");
  // RFC 9207: the callback names its issuer, exactly the configured one.
  if (query.iss !== myauth.settings.issuer) return refuse("issuer");
  if (query.error !== undefined || query.code === undefined) return refuse("denied");

  const redeemed = await myauth.client.redeem({
    code: query.code,
    verifier: flow.verifier,
    nonce: flow.nonce,
  });
  if (!redeemed.ok) return refuse(redeemed.reason);
  // The one link (point 2): any other person of MyAuth is no one here.
  if (redeemed.sub !== myauth.settings.link.sub) return refuse("subject");

  const result = await signInWithMyAuth(
    { auth: auth.auth, pool: deps.pool, keys: auth.keys },
    {
      userId: myauth.settings.link.userId,
      ipAddress: ctx.source,
      userAgent: (headers.get("user-agent") ?? "").slice(0, 512),
      requestId: ctx.requestId,
    },
  );
  if (!result.ok) return failure();
  return {
    status: 200,
    body: null,
    raw: { bytes: SIGNED_IN, contentType: HTML },
    headers: { ...PAGE_HEADERS, "set-cookie": result.setCookie },
  };
}

export const myauthCallbackHandler: Handler = async (ctx, deps) => {
  try {
    return await callback(ctx, deps);
  } catch (error) {
    // An internal error is the same page; its reason is written when the audit can be.
    if (!(error instanceof AuditUnavailable)) {
      await recordMyAuthFailure(deps.pool, "internal", null, ctx.requestId).catch(() => undefined);
    }
    return failure();
  }
};
