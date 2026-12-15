import { X509Certificate, type KeyObject } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const execute = promisify(execFile);
const LOXONE_ROOT_SHA256 = "db486e6a9d868ae2fd7e1b199c038924b3d270ce669b5ef37f1113b5bc3ec1d7";

export async function verifyMiniserverCertificate(
  input: string,
  expectedSerial: string,
  rootFingerprint = LOXONE_ROOT_SHA256,
): Promise<KeyObject> {
  const serial = expectedSerial.replace(/[:-]/gu, "").toUpperCase();
  if (!/^[0-9A-F]{12}$/u.test(serial)) throw new Error("A valid Miniserver serial number is required.");
  const blocks = input.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/gu);
  if (!blocks || blocks.length < 2 || blocks.length > 10) throw new Error("Invalid Miniserver certificate chain.");
  let certs: X509Certificate[];
  try {
    certs = blocks.map((block) => new X509Certificate(block));
  } catch {
    throw new Error("Invalid Miniserver certificate chain.");
  }
  const root = certs[0]!;
  const leaf = certs[certs.length - 1]!;
  if (root.fingerprint256.replace(/:/gu, "").toLowerCase() !== rootFingerprint.toLowerCase()) {
    throw new Error("The Miniserver certificate does not use the trusted Loxone root.");
  }
  for (let index = 1; index < certs.length; index += 1) {
    const issuer = certs[index - 1]!;
    const subject = certs[index]!;
    if (!issuer.ca || !subject.checkIssued(issuer) || !subject.verify(issuer.publicKey)) {
      throw new Error("Invalid Miniserver certificate chain.");
    }
  }
  const commonName = leaf.subject.split("\n").filter((line) => line.startsWith("CN="));
  if (commonName.length !== 1 || commonName[0]!.slice(3).toUpperCase() !== serial) {
    throw new Error("The Miniserver certificate serial does not match the configured serial.");
  }
  if (leaf.ca || leaf.publicKey.asymmetricKeyType !== "rsa") {
    throw new Error("Invalid Miniserver device certificate.");
  }
  const dir = await mkdtemp(join(tmpdir(), "houseviewer-certificate-"));
  try {
    const rootPath = join(dir, "root.pem");
    const leafPath = join(dir, "device.pem");
    const intermediatePath = join(dir, "intermediates.pem");
    await Promise.all([
      writeFile(rootPath, blocks[0]!, { mode: 0o600 }),
      writeFile(leafPath, blocks[blocks.length - 1]!, { mode: 0o600 }),
      writeFile(intermediatePath, blocks.slice(1, -1).join("\n"), { mode: 0o600 }),
    ]);
    const args = ["verify", "-purpose", "any", "-no-CApath", "-CAfile", rootPath];
    if (blocks.length > 2) args.push("-untrusted", intermediatePath);
    args.push(leafPath);
    await execute("openssl", args, { timeout: 10_000, maxBuffer: 16_000 });
  } catch {
    throw new Error("Miniserver certificate verification failed.");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  return leaf.publicKey;
}
