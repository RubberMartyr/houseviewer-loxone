import { constants, createCipheriv, createDecipheriv, generateKeyPairSync, privateDecrypt } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LoxoneReadClient } from "./loxone-client.js";

const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
const commands: string[] = [];
let key = Buffer.alloc(0);
let iv = Buffer.alloc(0);
let denyLogin = false;

function aes(plaintext: string): string {
  const bytes = Buffer.from(plaintext);
  const cipher = createCipheriv("aes-256-cbc", key, iv);
  cipher.setAutoPadding(false);
  return Buffer.concat([cipher.update(Buffer.concat([bytes, Buffer.alloc((16 - bytes.length % 16) % 16)])), cipher.final()]).toString("base64");
}

function decrypt(value: string): string {
  const decipher = createDecipheriv("aes-256-cbc", key, iv);
  decipher.setAutoPadding(false);
  return Buffer.concat([decipher.update(Buffer.from(decodeURIComponent(value), "base64")), decipher.final()])
    .toString("utf8").replace(/\0+$/u, "");
}

class FakeMiniserver extends EventTarget {
  static OPEN = 1;
  static CLOSING = 2;
  readyState = 0;
  binaryType = "";
  constructor(_url: string, _protocol: string) {
    super();
    queueMicrotask(() => { this.readyState = 1; this.dispatchEvent(new Event("open")); });
  }
  close() {
    this.readyState = 3;
    this.dispatchEvent(new Event("close"));
  }
  frame(type: number, payload: string | Buffer) {
    const bytes = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
    const header = Buffer.alloc(8);
    header[0] = 3;
    header[1] = type;
    header.writeUInt32LE(bytes.length, 4);
    this.dispatchEvent(new MessageEvent("message", { data: Uint8Array.from(header).buffer }));
    this.dispatchEvent(new MessageEvent("message", { data: typeof payload === "string" ? payload : Uint8Array.from(bytes).buffer }));
  }
  send(wire: string) {
    if (wire === "data/LoxAPP3.json") {
      commands.push(wire);
      this.frame(0, JSON.stringify({ rooms: { room: { name: "Kitchen" } }, controls: {} }));
      return;
    }
    if (wire.startsWith("jdev/sys/keyexchange/")) {
      const encrypted = Buffer.from(wire.slice("jdev/sys/keyexchange/".length), "base64");
      const block = privateDecrypt({ key: keys.privateKey, padding: constants.RSA_NO_PADDING }, encrypted);
      const payload = block.subarray(block.indexOf(0, 2) + 1).toString();
      const parts = payload.split(":");
      key = Buffer.from(parts[0]!, "hex");
      iv = Buffer.from(parts[1]!, "hex");
      this.frame(0, JSON.stringify({ LL: { Code: "200", value: aes("1234567890abcdef") } }));
      return;
    }
    const encryptedResponse = wire.startsWith("jdev/sys/fenc/");
    const ciphertext = wire.slice((encryptedResponse ? "jdev/sys/fenc/" : "jdev/sys/enc/").length);
    const decoded = decrypt(ciphertext);
    const match = /^(?:salt\/[^/]+|nextSalt\/[^/]+\/[^/]+)\/(.+)$/u.exec(decoded);
    if (!match) throw new Error("Invalid encrypted command");
    const command = match[1]!;
    commands.push(command);
    let result: string;
    if (command.startsWith("jdev/sys/getkey2/")) {
      result = JSON.stringify({ LL: { Code: "200", value: { key: "0123456789abcdef", salt: "test", hashAlg: "SHA256" } } });
    } else if (command.startsWith("jdev/sys/getjwt/")) {
      result = JSON.stringify(denyLogin
        ? { LL: { Code: "401", value: "Unauthorized" } }
        : { LL: { Code: "200", value: { token: "fake-token" } } });
    } else if (command.startsWith("authwithtoken/")) {
      result = JSON.stringify({ LL: { Code: "200", value: {} } });
    } else if (command === "data/LoxAPP3.json") {
      result = JSON.stringify({ rooms: { room: { name: "Kitchen" } }, controls: {} });
    } else if (command === "jdev/sps/enablebinstatusupdate") {
      const event = Buffer.alloc(24);
      event.writeDoubleLE(21.5, 16);
      this.frame(2, event);
      result = JSON.stringify({ LL: { Code: "200", value: "enabled" } });
    } else {
      throw new Error(`Unexpected fake Miniserver command: ${command}`);
    }
    this.frame(0, encryptedResponse ? aes(result) : result);
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
  commands.length = 0;
  denyLogin = false;
});

describe("read-only Miniserver handshake", () => {
  it("authenticates, reads structure and receives live states without sending control commands", async () => {
    vi.stubGlobal("WebSocket", FakeMiniserver);
    vi.stubGlobal("fetch", vi.fn(async () => new Response("synthetic certificate")));
    const events = vi.fn();
    const token = vi.fn(async () => {});
    const verify = vi.fn(async () => keys.publicKey);
    const client = new LoxoneReadClient(
      { name: "test", host: "127.0.0.1", port: 80, httpsPort: 443, preferHttps: false, username: "test", password: "example" },
      "0123456789AB", events, () => {}, undefined, token, verify,
    );
    await expect(client.connect()).resolves.toMatchObject({ rooms: { room: { name: "Kitchen" } } });
    expect(verify).toHaveBeenCalledWith("synthetic certificate", "0123456789AB");
    expect(token).toHaveBeenCalledWith("fake-token");
    expect(events).toHaveBeenCalledWith([expect.objectContaining({ type: "value", value: 21.5 })]);
    expect(commands).toHaveLength(4);
    expect(commands[0]).toBe("jdev/sys/getkey2/test");
    expect(commands[1]).toMatch(/^jdev\/sys\/getjwt\//u);
    expect(commands.slice(2)).toEqual(["data/LoxAPP3.json", "jdev/sps/enablebinstatusupdate"]);
    client.close();
  });

  it("reuses a saved token when reconnecting without requesting a new token", async () => {
    vi.stubGlobal("WebSocket", FakeMiniserver);
    vi.stubGlobal("fetch", vi.fn(async () => new Response("synthetic certificate")));
    const client = new LoxoneReadClient(
      { name: "test", host: "127.0.0.1", port: 80, httpsPort: 443, preferHttps: false, username: "test", password: "example" },
      "0123456789AB", () => {}, () => {}, "fake-token", async () => {},
      async () => keys.publicKey,
    );
    await client.connect();
    expect(commands[0]).toMatch(/^authwithtoken\/[a-f0-9]{64}\/test$/u);
    expect(commands.some((command) => command.startsWith("jdev/sys/getjwt/"))).toBe(false);
    client.close();
  });

  it("reports rejected credentials without proceeding to house data", async () => {
    vi.stubGlobal("WebSocket", FakeMiniserver);
    vi.stubGlobal("fetch", vi.fn(async () => new Response("synthetic certificate")));
    denyLogin = true;
    const client = new LoxoneReadClient(
      { name: "test", host: "127.0.0.1", port: 80, httpsPort: 443, preferHttps: false, username: "test", password: "example" },
      "0123456789AB", () => {}, () => {}, undefined, async () => {},
      async () => keys.publicKey,
    );
    await expect(client.connect()).rejects.toThrow("Miniserver request failed (401)");
    expect(commands.some((command) => command === "data/LoxAPP3.json")).toBe(false);
  });
});
