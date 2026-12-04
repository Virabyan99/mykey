// D-86 points 1.3, 2, 3 and 7: what the API is told about MyAuth. The API's
// server.ts reads the settings (MYKEY_MYAUTH_ISSUER, MYKEY_MYAUTH_CLIENT_ID,
// MYKEY_MYAUTH_LINK) and the client secret file; these are the rules it
// applies.

/** Production's address: the issuer setting refuses the start there (point 1.3). */
export const PRODUCTION_HOSTNAME = "mykey.nomikey.com";

export const MYAUTH_START_PATH = "/v1/auth/myauth/start";
export const MYAUTH_CALLBACK_PATH = "/v1/auth/myauth/callback";

/** The client secret's file name under the API's secret directory (point 7). */
export const CLIENT_SECRET_FILE = "myauth-client-secret";

export interface MyAuthSettings {
  /** The issuer exactly as MyAuth names it, e.g. https://auth.nomiauth.com/api/auth. */
  issuer: string;
  clientId: string;
  clientSecret: string;
  /** The callback URI registered in MyAuth: the API's origin and MYAUTH_CALLBACK_PATH. */
  redirectUri: string;
  /** The one link (point 2): this MyAuth `sub` signs in as this MyKey account. */
  link: { sub: string; userId: string };
}

/** An https URL with no query, no fragment, no credentials and no trailing slash. */
export function isIssuer(text: string): boolean {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return false;
  }
  return (
    url.protocol === "https:" &&
    url.search === "" &&
    url.hash === "" &&
    url.username === "" &&
    url.password === "" &&
    !text.endsWith("/") &&
    url.href === text
  );
}

/** A client id as MyKey accepts it: printable ASCII without space or colon (it is half of Basic). */
export function isClientId(text: string): boolean {
  return /^[\x21-\x39\x3b-\x7e]{1,255}$/.test(text);
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * `MYKEY_MYAUTH_LINK` is `<MyKey account id>:<MyAuth sub>`. The account id is a
 * UUID and has no colon, so the first colon divides the two; the `sub` is
 * printable ASCII without space (MyAuth's guide says only that it is random).
 */
export function parseLink(text: string): { sub: string; userId: string } | null {
  const at = text.indexOf(":");
  if (at === -1) return null;
  const userId = text.slice(0, at);
  const sub = text.slice(at + 1);
  if (!UUID.test(userId) || !/^[\x21-\x7e]{1,255}$/.test(sub)) return null;
  return { sub, userId };
}
