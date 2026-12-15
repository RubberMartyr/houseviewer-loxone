import { createHmac, generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import { LoxoneEncryptionSession, passwordChallenge, tokenChallenge } from "./loxone-crypto.js";

describe("Loxone encrypted authentication", () => {
  it("calculates the documented SHA256 password challenge", () => {
    expect(passwordChallenge(
      "loxberry",
      "TestPass!23",
      "41B0A8F1",
      "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
      "SHA256",
    )).toBe("6811aac909afa7d530fd1cf87a28e4a9db15ad4e99eea57b33944319b05a86c5");
  });

  it("supports SHA1 token challenges and rejects malformed keys and algorithms", () => {
    const expected = createHmac("sha1", Buffer.from("0123456789abcdef", "hex")).update("token").digest("hex");
    expect(tokenChallenge("token", "0123456789abcdef", "SHA1")).toBe(expected);
    expect(() => tokenChallenge("token", "not-hex", "SHA1")).toThrow();
    expect(() => passwordChallenge("a", "b", "c", "00", "MD5")).toThrow();
  });

  it("creates encrypted exchange and response-protected commands", () => {
    const { publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const session = new LoxoneEncryptionSession(publicKey);
    expect(session.keyExchangeCommand()).toMatch(/^jdev\/sys\/keyexchange\/[A-Za-z0-9+/]+=*$/u);
    const first = session.encryptCommand("jdev/sys/getjwt/test", true);
    const second = session.encryptCommand("authwithtoken/test", true);
    expect(first).toMatch(/^jdev\/sys\/fenc\//u);
    expect(second).toMatch(/^jdev\/sys\/fenc\//u);
    const firstPlain = session.decryptResponse(decodeURIComponent(first.slice("jdev/sys/fenc/".length)));
    const secondPlain = session.decryptResponse(decodeURIComponent(second.slice("jdev/sys/fenc/".length)));
    const salt = /^salt\/([a-f0-9]{32})\/jdev\/sys\/getjwt\/test$/u.exec(firstPlain)?.[1];
    expect(salt).toBeDefined();
    expect(secondPlain).toMatch(new RegExp(`^nextSalt/${salt}/[a-f0-9]{32}/authwithtoken/test$`, "u"));
    expect(() => session.decryptResponse("not base64")).toThrow();
    expect(() => session.decryptResponse("AA==")).toThrow();
  });
});
