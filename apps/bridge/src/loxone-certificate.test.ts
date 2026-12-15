import { execFileSync } from "node:child_process";
import { X509Certificate } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { verifyMiniserverCertificate } from "./loxone-certificate.js";

let dir = "";
let chain = "";
let fingerprint = "";
const serial = "0123456789AB";

describe("Miniserver certificate verification", () => {
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "houseviewer-cert-test-"));
    const rootKey = join(dir, "root.key");
    const rootCert = join(dir, "root.crt");
    const leafKey = join(dir, "leaf.key");
    const leafCsr = join(dir, "leaf.csr");
    const leafCert = join(dir, "leaf.crt");
    const run = (...args: string[]) => execFileSync("openssl", args, { stdio: "ignore" });
    run("req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", rootKey, "-out", rootCert, "-days", "1", "-subj", "/CN=Test root", "-addext", "basicConstraints=critical,CA:TRUE");
    run("req", "-newkey", "rsa:2048", "-nodes", "-keyout", leafKey, "-out", leafCsr, "-subj", `/CN=${serial}`);
    run("x509", "-req", "-in", leafCsr, "-CA", rootCert, "-CAkey", rootKey, "-CAcreateserial", "-out", leafCert, "-days", "1");
    const root = await readFile(rootCert, "utf8");
    chain = `${root}\n${await readFile(leafCert, "utf8")}`;
    fingerprint = new X509Certificate(root).fingerprint256.replace(/:/gu, "").toLowerCase();
  });

  afterAll(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it("accepts only a valid pinned chain for the configured device", async () => {
    expect((await verifyMiniserverCertificate(chain, serial, fingerprint)).asymmetricKeyType).toBe("rsa");
    await expect(verifyMiniserverCertificate(chain, "0123456789AC", fingerprint)).rejects.toThrow("serial");
    await expect(verifyMiniserverCertificate(chain, serial, "00".repeat(32))).rejects.toThrow("trusted");
    await expect(verifyMiniserverCertificate("not a chain", serial, fingerprint)).rejects.toThrow("chain");
  });
});
