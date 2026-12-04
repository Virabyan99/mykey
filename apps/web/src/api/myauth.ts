// D-86 (the MyAuth demonstration branch): sign-in with MyAuth on staging.
// The workspace is one static build for every host; the API marks its index
// with <meta name="mykey-myauth" content="enabled"> only where the issuer is
// set. The link is a plain navigation: the API answers it with a redirect to
// MyAuth, and MyKey's own TOTP step follows the return. No browser type here,
// so the unit tests read this module through index.ts.
import { ROUTES } from "@mykey/contracts";

const start = ROUTES.find((route) => route.id === "auth.myauth.start");
if (start === undefined) throw new Error("no auth.myauth.start in the contract");

/** The start route's path, from the contract. */
export const MYAUTH_START: string = start.path;

/** The API's marker, as a selector. */
export const MYAUTH_MARKER_SELECTOR = 'meta[name="mykey-myauth"][content="enabled"]';

/** True when the API marked this page (`find` is the page's querySelector). */
export function myauthOffered(find: (selector: string) => unknown): boolean {
  return find(MYAUTH_MARKER_SELECTOR) !== null;
}
