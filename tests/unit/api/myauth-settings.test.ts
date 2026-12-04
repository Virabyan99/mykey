// D-86 points 1.3, 2 and 7: the MyAuth settings of the API. Off unless the
// issuer is set; refused on production's address; the client secret is a
// file under the API's secret directory, never a variable.
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { MissingSetting, configFromEnvironment } from "@mykey/api";

const directory = mkdtempSync(join(tmpdir(), "mykey-myauth-settings-"));
const secrets = join(directory, "secrets");
afterAll(() => {
  rmSync(directory, { recursive: true, force: true });
});
writeFileSync(join(directory, "db-password"), "synthetic");

const account = randomUUID();
const STAGING = "https://mykey-staging.nomikey.com";

function env(change: Record<string, string | undefined>): NodeJS.ProcessEnv {
  return {
    MYKEY_BUILD: "abcdef1",
    MYKEY_BASE_URL: STAGING,
    MYKEY_BACKEND_INCARNATION: randomUUID(),
    MYKEY_API_TLS_CERT_FILE: "/run/mykey/tls/api.crt",
    MYKEY_API_TLS_KEY_FILE: "/run/mykey/tls/api.key",
    MYKEY_DB_HOST: "postgres",
    MYKEY_DB_PASSWORD_FILE: join(directory, "db-password"),
    MYKEY_DB_CA_FILE: "/run/mykey/tls/ca.crt",
    MYKEY_GATE_PATH: "/run/mykey/gate/gate.json",
    MYKEY_HOST_INSTANCE_ID: randomUUID(),
    MYKEY_API_SECRETS_DIR: secrets,
    MYKEY_MYAUTH_ISSUER: "https://auth.nomiauth.com/api/auth",
    MYKEY_MYAUTH_CLIENT_ID: "client-id-1",
    MYKEY_MYAUTH_LINK: `${account}:sub-9f2c`,
    ...change,
  };
}

function refusal(change: Record<string, string | undefined>): MissingSetting {
  try {
    configFromEnvironment(env(change));
  } catch (error) {
    if (error instanceof MissingSetting) return error;
    throw error;
  }
  throw new Error("the start was not refused");
}

const writeSecret = (value: string): void => {
  rmSync(secrets, { recursive: true, force: true });
  mkdirSync(secrets);
  writeFileSync(join(secrets, "myauth-client-secret"), value);
};

describe("the MyAuth settings (D-86)", () => {
  it("are off with the issuer empty or absent, whatever else is set, on any address", () => {
    for (const issuer of ["", undefined]) {
      expect(configFromEnvironment(env({ MYKEY_MYAUTH_ISSUER: issuer })).myauth).toBeUndefined();
      expect(
        configFromEnvironment(
          env({ MYKEY_MYAUTH_ISSUER: issuer, MYKEY_BASE_URL: "https://mykey.nomikey.com" }),
        ).myauth,
      ).toBeUndefined();
    }
  });

  it("with the issuer set: the issuer, the client, the one link, the secret from its file and the exact callback URI", () => {
    writeSecret("synthetic-client-secret\n");
    const settings = configFromEnvironment(env({})).myauth;
    expect(settings).toEqual({
      issuer: "https://auth.nomiauth.com/api/auth",
      clientId: "client-id-1",
      clientSecret: "synthetic-client-secret",
      redirectUri: "https://mykey-staging.nomikey.com/v1/auth/myauth/callback",
      link: { sub: "sub-9f2c", userId: account },
    });
  });

  it("refuses to start with the issuer set when MYKEY_BASE_URL is production's address (point 1.3)", () => {
    writeSecret("synthetic-client-secret");
    const refused = refusal({ MYKEY_BASE_URL: "https://mykey.nomikey.com" });
    expect(refused.setting).toBe("MYKEY_MYAUTH_ISSUER");
    expect(refused.message).toContain("production");
  });

  it("refuses an issuer that is not an https URL without query or fragment", () => {
    writeSecret("synthetic-client-secret");
    for (const issuer of [
      "http://auth.nomiauth.com/api/auth",
      "https://auth.nomiauth.com/api/auth?x=1",
      "https://auth.nomiauth.com/api/auth#f",
      "auth.nomiauth.com",
      "https://auth.nomiauth.com/api/auth/",
    ]) {
      expect(refusal({ MYKEY_MYAUTH_ISSUER: issuer }).setting, issuer).toBe("MYKEY_MYAUTH_ISSUER");
    }
  });

  it("refuses a missing client id, a missing or malformed link, and a missing or empty secret file", () => {
    writeSecret("synthetic-client-secret");
    expect(refusal({ MYKEY_MYAUTH_CLIENT_ID: undefined }).setting).toBe("MYKEY_MYAUTH_CLIENT_ID");
    expect(refusal({ MYKEY_MYAUTH_CLIENT_ID: "a b" }).setting).toBe("MYKEY_MYAUTH_CLIENT_ID");
    for (const link of [
      undefined,
      "",
      "sub-only",
      `not-a-uuid:sub`,
      `${account}:`,
      `${account}:a b`,
    ]) {
      expect(refusal({ MYKEY_MYAUTH_LINK: link }).setting, String(link)).toBe("MYKEY_MYAUTH_LINK");
    }
    writeSecret("  \n");
    expect(refusal({}).setting).toBe("MYKEY_MYAUTH_ISSUER");
    rmSync(secrets, { recursive: true, force: true });
    expect(refusal({}).setting).toBe("MYKEY_MYAUTH_ISSUER");
  });
});
