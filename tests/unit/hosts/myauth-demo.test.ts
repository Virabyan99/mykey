// D-86 points 1, 4, 7 and 9 (the MyAuth demonstration branch): the host side.
// This branch's files, images and releases go to staging only; the API gets
// one way out, to MyAuth's address on 443; the client secret is a file
// installed from stdin; the way back removes all of it.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  DEMO_STAGING_ONLY,
  MYAUTH_ADDRESS,
  MYAUTH_SECRET_PATH,
  demoRefusal,
  myauthOffCommand,
  parseHostArgs,
  secretInstallCommand,
} from "../../../scripts/host.ts";

const root = join(import.meta.dirname, "..", "..", "..");
const read = (path: string): string => readFileSync(join(root, path), "utf8");

describe("staging only (D-86 point 1)", () => {
  it("refuses, on any host but staging, every command that carries this branch's files, images or settings", () => {
    expect([...DEMO_STAGING_ONLY].sort()).toEqual(
      ["apply", "deploy", "env", "image", "myauth-off", "myauth-secret", "push", "up"].sort(),
    );
    for (const host of ["prod", "drill"]) {
      for (const argv of [
        ["push"],
        ["apply", "firewall"],
        ["up"],
        ["deploy", "--release", "r", "--stay-closed"],
      ]) {
        const refusal = demoRefusal(parseHostArgs([host, ...argv]));
        expect(refusal, `${host} ${argv.join(" ")}`).toMatch(/D-86/);
      }
    }
    for (const argv of [
      ["push"],
      ["apply", "firewall"],
      ["up"],
      ["myauth-secret"],
      ["myauth-off"],
    ]) {
      expect(demoRefusal(parseHostArgs(["staging", ...argv])), argv.join(" ")).toBeNull();
    }
    // Reading a host is not carrying anything to it.
    expect(demoRefusal(parseHostArgs(["prod", "status"]))).toBeNull();
  });

  it("env takes the three MyAuth settings on staging only", () => {
    for (const key of ["MYKEY_MYAUTH_ISSUER", "MYKEY_MYAUTH_CLIENT_ID", "MYKEY_MYAUTH_LINK"]) {
      expect(parseHostArgs(["staging", "env", key, "v"])).toMatchObject({ command: "env", key });
      expect(() => parseHostArgs(["prod", "env", key, "v"]), key).toThrow(/staging/);
    }
  });
});

describe("the client secret (D-86 point 7)", () => {
  it("is installed from stdin as the API's file, owner 1000, mode 0400", () => {
    expect(MYAUTH_SECRET_PATH).toBe("/etc/mykey/secrets/api/myauth-client-secret");
    expect(parseHostArgs(["staging", "myauth-secret"])).toEqual({
      host: "staging",
      via: "vpn",
      command: "myauth-secret",
    });
    expect(() => parseHostArgs(["staging", "myauth-secret", "value"])).toThrow();
    expect(secretInstallCommand(MYAUTH_SECRET_PATH, "1000:1000")).toContain(
      "install -m 0400 -o 1000 -g 1000 /dev/stdin /etc/mykey/secrets/api/myauth-client-secret",
    );
  });
});

describe("the way back (D-86 point 9)", () => {
  it("myauth-off shreds the secret, removes the three settings and the idp network", () => {
    const command = myauthOffCommand();
    expect(command).toContain("shred -u /etc/mykey/secrets/api/myauth-client-secret");
    expect(command).toContain(
      "sed -i '/^MYKEY_MYAUTH_\\(ISSUER\\|CLIENT_ID\\|LINK\\)=/d' /etc/mykey/host.env",
    );
    expect(command).toContain("docker network rm mykey_idp");
  });
});

describe("the API's one way out (D-86 point 4)", () => {
  it("MyAuth's address is the one D-86 names", () => {
    expect(MYAUTH_ADDRESS).toBe("147.135.112.27");
  });

  it("the firewall has one rule for mk-idp: to that address, TCP 443; mk-idp has no DNS rule", () => {
    const rules = read("infra/hosts/firewall/mykey.nft")
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => !line.startsWith("#") && line.includes("mk-idp"));
    expect(rules).toEqual([
      `iifname "mk-idp" oifname $PUBLIC_IF ip daddr ${MYAUTH_ADDRESS} tcp dport 443 accept`,
    ]);
    // The resolver stays the two networks' of D-21.
    const dns = read("infra/hosts/firewall/mykey.nft")
      .split("\n")
      .filter((line) => line.includes("@dns") && line.includes("iifname"));
    expect(dns.join("\n")).not.toContain("mk-idp");
    // No address set and no name: egress-names.conf does not name MyAuth.
    expect(read("infra/hosts/firewall/egress-names.conf")).not.toContain("nomiauth");
  });

  it("the edge has a second router for the callback path with its access log off", () => {
    const dynamic = read("infra/compose/host/traefik-dynamic.yml");
    expect(dynamic).toContain(
      "rule: 'Host(`{{ env \"MYKEY_HOSTNAME\" }}`) && Path(`/v1/auth/myauth/callback`)'",
    );
    // The router's block: from its name to the next section of `http`.
    const start = dynamic.indexOf("    myauth-callback:");
    expect(start).toBeGreaterThan(0);
    const block = dynamic.slice(start, dynamic.indexOf("\n  middlewares:", start));
    expect(block).toMatch(/\n {6}observability:\n {8}accessLogs: false\n/);
    expect(block).toContain("service: api");
    // The first router stays as it was, with its access log.
    const api = dynamic.slice(dynamic.indexOf("    api:"), start);
    expect(api).not.toContain("observability");
  });
});
