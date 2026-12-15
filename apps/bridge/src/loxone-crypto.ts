import {
  constants,
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  publicEncrypt,
  randomBytes,
  type KeyObject,
} from "node:crypto";

type HashAlgorithm = "sha1" | "sha256";

function hashAlgorithm(value: string): HashAlgorithm {
  const name = value.toUpperCase().replace(/-/gu, "");
  if (name === "SHA1") return "sha1";
  if (name === "SHA256") return "sha256";
  throw new Error("Unsupported Miniserver hash algorithm.");
}

function challengeKey(key: string): Buffer {
  if (!/^(?:[0-9a-f]{2})+$/iu.test(key)) throw new Error("Invalid Miniserver challenge key.");
  return Buffer.from(key, "hex");
}

export function passwordChallenge(
  username: string,
  password: string,
  salt: string,
  key: string,
  algorithm: string,
): string {
  const digest = hashAlgorithm(algorithm);
  const passwordHash = createHash(digest).update(`${password}:${salt}`, "utf8").digest("hex").toUpperCase();
  return createHmac(digest, challengeKey(key)).update(`${username}:${passwordHash}`, "utf8").digest("hex");
}

export function tokenChallenge(token: string, key: string, algorithm: string): string {
  return createHmac(hashAlgorithm(algorithm), challengeKey(key)).update(token, "utf8").digest("hex");
}

export class LoxoneEncryptionSession {
  private readonly key = randomBytes(32);
  private readonly iv = randomBytes(16);
  private previousSalt: string | undefined;

  constructor(private readonly verifiedPublicKey: KeyObject) {
    if (verifiedPublicKey.type !== "public" || verifiedPublicKey.asymmetricKeyType !== "rsa") {
      throw new Error("A verified Miniserver RSA public key is required.");
    }
  }

  keyExchangeCommand(): string {
    const material = `${this.key.toString("hex")}:${this.iv.toString("hex")}`;
    const encrypted = publicEncrypt(
      { key: this.verifiedPublicKey, padding: constants.RSA_PKCS1_PADDING },
      Buffer.from(material, "ascii"),
    );
    return `jdev/sys/keyexchange/${encrypted.toString("base64")}`;
  }

  encryptCommand(command: string, encryptResponse: boolean): string {
    if (!command || command.includes("\0")) throw new Error("Invalid Miniserver command.");
    const salt = randomBytes(16).toString("hex");
    const prefix = this.previousSalt ? `nextSalt/${this.previousSalt}/${salt}` : `salt/${salt}`;
    const plain = Buffer.from(`${prefix}/${command}`, "utf8");
    const padding = (16 - (plain.length % 16)) % 16;
    const cipher = createCipheriv("aes-256-cbc", this.key, this.iv);
    cipher.setAutoPadding(false);
    const encrypted = Buffer.concat([cipher.update(Buffer.concat([plain, Buffer.alloc(padding)])), cipher.final()]);
    this.previousSalt = salt;
    return `jdev/sys/${encryptResponse ? "fenc" : "enc"}/${encodeURIComponent(encrypted.toString("base64"))}`;
  }

  decryptResponse(encoded: string): string {
    if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u.test(encoded)) {
      throw new Error("Invalid encrypted Miniserver response.");
    }
    const encrypted = Buffer.from(encoded, "base64");
    if (!encrypted.length || encrypted.length % 16 !== 0) throw new Error("Invalid encrypted Miniserver response.");
    const decipher = createDecipheriv("aes-256-cbc", this.key, this.iv);
    decipher.setAutoPadding(false);
    const plain = Buffer.concat([decipher.update(encrypted), decipher.final()]);
    let length = plain.length;
    while (length > 0 && plain[length - 1] === 0) length -= 1;
    return new TextDecoder("utf-8", { fatal: true }).decode(plain.subarray(0, length));
  }
}
