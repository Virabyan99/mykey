// D-86 (the MyAuth demonstration branch): the sign-in page offers MyAuth only
// where the API marked the page, and its link is the contract's start route.
import { describe, expect, it } from "vitest";
import { MYAUTH_START, myauthOffered } from "@mykey/web";

/** A page whose one meta element is `<meta name="mykey-myauth" content=…>`, or none. */
const page =
  (content: string | null) =>
  (selector: string): unknown =>
    content !== null && selector === `meta[name="mykey-myauth"][content="${content}"]` ? {} : null;

describe("the MyAuth link (D-86)", () => {
  it("goes to the contract's start route", () => {
    expect(MYAUTH_START).toBe("/v1/auth/myauth/start");
  });

  it("is offered only when the page carries the API's marker", () => {
    expect(myauthOffered(page("enabled"))).toBe(true);
    expect(myauthOffered(page(null))).toBe(false);
    expect(myauthOffered(page("disabled"))).toBe(false);
  });
});
