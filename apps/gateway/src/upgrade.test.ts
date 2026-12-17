import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

describe("LoxBerry plugin upgrade", () => {
  it("preserves the house, gateway pairing and bridge credentials before services start", async () => {
    const root = await mkdtemp(join(tmpdir(), "houseviewer-upgrade-"));
    try {
      const bin = join(root, "bin", "houseviewerloxone", "houseviewer-loxone");
      const dataRoot = join(root, "data");
      const data = join(dataRoot, "houseviewerloxone");
      const temp = join(root, "installer");
      await Promise.all([mkdir(bin, { recursive: true }), mkdir(data, { recursive: true }), mkdir(temp)]);
      const files = {
        "gateway-state.json": JSON.stringify({ architecturalHouse: { levels: ["saved"] }, decisions: ["confirmed"], installations: ["paired"] }),
        "miniserver-bridge.json": JSON.stringify({ number: 1, serial: "0123456789AB", token: "test-token" }),
        "architectural-house.json.bak": '{"backup":true}',
      };
      for (const [name, content] of Object.entries(files)) await writeFile(join(data, name), content);
      for (const name of ["stop.sh", "install-runtime.sh"]) await writeFile(join(bin, name), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
      await writeFile(join(bin, "start.sh"), "#!/bin/sh\ntest -f \"$LBPDATA/$1/gateway-state.json\" && test -f \"$LBPDATA/$1/miniserver-bridge.json\"\n", { mode: 0o755 });
      const env = { ...process.env, LBPBIN: join(root, "bin"), LBPDATA: dataRoot, LBPLOG: join(root, "log") };
      const args = ["tmp", "houseviewerloxone", "houseviewerloxone", "0.2.7", root, temp];
      execFileSync("bash", [resolve("loxberry/preupgrade.sh"), ...args], { env });
      await rm(data, { recursive: true });
      execFileSync("bash", [resolve("loxberry/postinstall.sh"), ...args], { env });
      for (const [name, content] of Object.entries(files)) expect(await readFile(join(data, name), "utf8")).toBe(content);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
