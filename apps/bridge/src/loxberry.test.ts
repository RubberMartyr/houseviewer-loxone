import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readLoxberryMiniserver } from "./loxberry.js";

let home = "";
const originalHome = process.env.LBHOMEDIR;

describe("LoxBerry Miniserver configuration", () => {
  beforeAll(async () => {
    home = await mkdtemp(join(tmpdir(), "loxberry-sdk-test-"));
    const sdk = join(home, "libs/perllib/LoxBerry");
    await mkdir(sdk, { recursive: true });
    await writeFile(join(sdk, "System.pm"), `
package LoxBerry::System;
sub get_miniservers {
  return (1 => {
    Name => 'Test server', IPAddress => '127.0.0.1',
    Port => 8080, PortHttps => 8443, PreferHttps => 0,
    Admin_RAW => 'test-user', Pass_RAW => 'test-password',
    Admin => 'encoded-user', Pass => 'encoded-password',
  });
}
sub is_enabled { return $_[0] ? 1 : 0; }
1;
`);
    process.env.LBHOMEDIR = home;
  });

  afterAll(async () => {
    if (originalHome === undefined) delete process.env.LBHOMEDIR;
    else process.env.LBHOMEDIR = originalHome;
    if (home) await rm(home, { recursive: true, force: true });
  });

  it("reads the selected server and raw credentials through the SDK", async () => {
    await expect(readLoxberryMiniserver(1)).resolves.toEqual({
      name: "Test server",
      host: "127.0.0.1",
      port: 8080,
      httpsPort: 8443,
      preferHttps: false,
      username: "test-user",
      password: "test-password",
    });
  });

  it("reports missing or invalid selections without returning credentials", async () => {
    await expect(readLoxberryMiniserver(2)).rejects.toThrow("Could not read the selected Miniserver");
    await expect(readLoxberryMiniserver(0)).rejects.toThrow("Invalid Miniserver number");
  });
});
