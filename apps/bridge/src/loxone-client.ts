import { randomBytes } from "node:crypto";
import type { LoxberryMiniserver } from "./loxberry.js";
import { verifyMiniserverCertificate } from "./loxone-certificate.js";
import { LoxoneEncryptionSession, passwordChallenge, tokenChallenge } from "./loxone-crypto.js";
import type { LoxoneEvent } from "./loxone-events.js";
import { LoxoneSocket } from "./loxone-socket.js";

type JsonObject = Record<string, unknown>;

function object(value: unknown): JsonObject {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid Miniserver response.");
  return value as JsonObject;
}

function ll(raw: string): JsonObject {
  let parsed: JsonObject;
  try {
    parsed = object(object(JSON.parse(raw) as unknown).LL);
  } catch {
    throw new Error("Invalid Miniserver response.");
  }
  const code = Number(parsed.Code ?? parsed.code);
  if (code !== 200) throw new Error(`Miniserver request failed (${Number.isFinite(code) ? code : "invalid response"}).`);
  return parsed;
}

function string(value: unknown): string {
  if (typeof value !== "string" || !value) throw new Error("Incomplete Miniserver response.");
  return value;
}

function authority(host: string, port: number): string {
  if (!host || /[/?#@\s]/u.test(host)) throw new Error("Invalid LoxBerry Miniserver address.");
  return `${host.includes(":") && !host.startsWith("[") ? `[${host}]` : host}:${port}`;
}

function encryptedResponse(raw: string, encryption: LoxoneEncryptionSession): JsonObject {
  if (raw.trimStart().startsWith("{")) {
    ll(raw);
    throw new Error("The Miniserver returned an unencrypted authentication response.");
  }
  return ll(encryption.decryptResponse(raw.trim()));
}

export class LoxoneReadClient {
  private socket: LoxoneSocket | undefined;
  private token: string | undefined;
  private encryption: LoxoneEncryptionSession | undefined;
  private readonly clientId = randomBytes(16).toString("hex").replace(
    /^(.{8})(.{4})(.{4})(.{16})$/u, "$1-$2-$3-$4",
  );

  constructor(
    private readonly config: LoxberryMiniserver,
    private readonly serial: string,
    private readonly onEvents: (events: LoxoneEvent[]) => void,
    private readonly onClose: (reason: string) => void,
    existingToken?: string,
    private readonly onToken: (token: string) => Promise<void> = async () => {},
    private readonly verifyCertificate = verifyMiniserverCertificate,
  ) {
    this.token = existingToken;
  }

  async connect(): Promise<unknown> {
    if (this.config.preferHttps) {
      throw new Error("This read-only connection currently supports Miniserver Gen 1 HTTP only.");
    }
    const host = authority(this.config.host, this.config.port);
    const certificateResponse = await fetch(`http://${host}/jdev/sys/getcertificate`, {
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
    if (!certificateResponse.ok) throw new Error("The Miniserver certificate could not be retrieved.");
    const length = Number(certificateResponse.headers.get("content-length") ?? 0);
    if (length > 100_000) throw new Error("The Miniserver certificate response is too large.");
    if (!certificateResponse.body) throw new Error("The Miniserver certificate response is empty.");
    const reader = certificateResponse.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > 100_000) {
        await reader.cancel();
        throw new Error("The Miniserver certificate response is too large.");
      }
      chunks.push(value);
    }
    const certificateText = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
    let certificate = certificateText;
    if (certificateText.trimStart().startsWith("{")) {
      certificate = string(ll(certificateText).value);
    }
    if (certificate.length > 100_000) throw new Error("The Miniserver certificate response is too large.");
    const publicKey = await this.verifyCertificate(certificate, this.serial);
    const encryption = new LoxoneEncryptionSession(publicKey);
    const socket = new LoxoneSocket(`ws://${host}/ws/rfc6455`, this.onEvents, this.onClose);
    this.encryption = encryption;
    this.socket = socket;
    try {
      await socket.open();
      const exchange = ll(await socket.request(encryption.keyExchangeCommand()));
      const challenge = encryption.decryptResponse(string(exchange.value));
      if (!/^(?:[0-9a-f]{2})+$/iu.test(challenge)) throw new Error("Invalid Miniserver key exchange challenge.");
      const user = encodeURIComponent(this.config.username);
      if (this.token) {
        const proof = tokenChallenge(this.token, challenge, "SHA256");
        encryptedResponse(await socket.request(encryption.encryptCommand(`authwithtoken/${proof}/${user}`, true)), encryption);
      } else {
        const keyResponse = encryptedResponse(await socket.request(encryption.encryptCommand(`jdev/sys/getkey2/${user}`, true)), encryption);
        const key = object(keyResponse.value);
        const hash = passwordChallenge(
          this.config.username, this.config.password, string(key.salt), string(key.key), string(key.hashAlg ?? "SHA1"),
        );
        const command = `jdev/sys/getjwt/${hash}/${user}/4/${this.clientId}/HouseViewer%20Loxone`;
        const tokenResponse = encryptedResponse(await socket.request(encryption.encryptCommand(command, true)), encryption);
        this.token = string(object(tokenResponse.value).token);
        await this.onToken(this.token);
      }
      const rawStructure = await socket.request("data/LoxAPP3.json");
      let structure: unknown;
      try {
        structure = JSON.parse(rawStructure) as unknown;
      } catch {
        throw new Error("The Miniserver returned invalid LoxAPP3.json.");
      }
      const root = object(structure);
      if (!root.rooms || !root.controls) {
        const keys = Object.keys(root).slice(0, 8).join(",");
        const code = root.LL && typeof root.LL === "object" ? (root.LL as JsonObject).Code ?? (root.LL as JsonObject).code : undefined;
        throw new Error(`The Miniserver returned an incomplete LoxAPP3.json (keys: ${keys || "none"}${code !== undefined ? `, code: ${String(code)}` : ""}).`);
      }
      ll(await socket.request(encryption.encryptCommand("jdev/sps/enablebinstatusupdate", false)));
      return structure;
    } catch (error) {
      socket.close();
      this.socket = undefined;
      throw error;
    }
  }

  close(): void {
    this.socket?.close();
    this.socket = undefined;
    this.encryption = undefined;
  }
}
