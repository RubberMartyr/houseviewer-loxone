import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { readLoxberryMiniserver } from "./loxberry.js";
import { LoxoneReadClient, SavedTokenRejectedError } from "./loxone-client.js";
import type { LoxoneEvent } from "./loxone-events.js";
import { structureToInventory } from "./loxone.js";

const port = Number(process.env.BRIDGE_PORT ?? 5181);
const gatewayUrl = process.env.GATEWAY_URL ?? "http://127.0.0.1:5180";
const dataDir = resolve(process.env.DATA_DIR ?? "data");
const settingsPath = resolve(dataDir, "miniserver-bridge.json");
type Settings = { number: number; serial: string; token: string; projectId: string; loxoneToken?: string; loxoneTokenValidUntil?: number };
let settings: Settings | undefined;
let client: LoxoneReadClient | undefined;
let status = "Not configured.";
let connected = false;
let generation = 0;
let heartbeat: NodeJS.Timeout | undefined;
let retry: NodeJS.Timeout | undefined;
let retryDelay = 1000;
let ready = false;
let buffered: LoxoneEvent[] = [];
let publishChain = Promise.resolve();
let settingsWriteChain = Promise.resolve();

function saveSettings(value: Settings, session?: number): Promise<void> {
  const operation = settingsWriteChain.then(async () => {
    if (session !== undefined && session !== generation) throw new Error("Miniserver connection was replaced.");
    const temporary = `${settingsPath}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, JSON.stringify(value), { mode: 0o600, flag: "wx" });
      if (session !== undefined && session !== generation) throw new Error("Miniserver connection was replaced.");
      await rename(temporary, settingsPath);
    } catch (error) {
      await unlink(temporary).catch((cleanupError: NodeJS.ErrnoException) => {
        if (cleanupError.code !== "ENOENT") console.error("Could not remove temporary bridge configuration.");
      });
      throw error;
    }
  });
  settingsWriteChain = operation.catch(() => {});
  return operation;
}

function respond(res: ServerResponse, code: number, body: unknown): void {
  res.writeHead(code, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

async function body(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of req) {
    const bytes = Buffer.from(chunk as Uint8Array);
    length += bytes.length;
    if (length > 32_000) throw new Error("Request too large.");
    chunks.push(bytes);
  }
  const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Invalid request.");
  return parsed as Record<string, unknown>;
}

async function post(path: string, value: unknown, current: Settings, timeoutMs = 10_000): Promise<void> {
  const started = Date.now();
  let response: Response;
  try {
    response = await fetch(`${gatewayUrl}${path}`, {
      method: "POST",
      headers: { authorization: `Bearer ${current.token}`, "content-type": "application/json" },
      body: JSON.stringify(value),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : "request failed";
    const message = `Gateway request ${path} failed after ${Date.now() - started} ms: ${reason}`;
    console.error(message);
    throw new Error(message);
  }
  if (!response.ok) throw new Error(`Gateway rejected the Miniserver data (${response.status}).`);
}

function queueEvents(events: LoxoneEvent[], current: Settings, session: number): void {
  if (!ready) {
    buffered.push(...events);
    if (buffered.length > 50_000) throw new Error("Too many initial Miniserver events.");
    return;
  }
  publishChain = publishChain.then(async () => {
    for (let offset = 0; offset < events.length && session === generation && connected; offset += 500) {
      await post("/api/bridge/raw", { events: events.slice(offset, offset + 500) }, current);
    }
  }).catch((error: unknown) => {
    if (session !== generation) return;
    status = error instanceof Error ? error.message : "Could not publish Miniserver states.";
    client?.close();
  });
}

function stop(): void {
  generation += 1;
  if (heartbeat) clearInterval(heartbeat);
  if (retry) clearTimeout(retry);
  heartbeat = undefined;
  retry = undefined;
  ready = false;
  connected = false;
  buffered = [];
  client?.close();
  client = undefined;
}

function scheduleReconnect(session: number): void {
  if (session !== generation || retry) return;
  connected = false;
  ready = false;
  status = `Reconnecting. ${status}`;
  if (heartbeat) clearInterval(heartbeat);
  heartbeat = undefined;
  retry = setTimeout(() => {
    retry = undefined;
    void start();
  }, retryDelay);
  retryDelay = Math.min(60_000, retryDelay * 2);
}

function requiresAttention(message: string): boolean {
  return /Miniserver request failed \((401|403|423|429|460|463|464|465)\)/u.test(message) ||
    message.includes("The Miniserver returned an invalid token expiry.") ||
    message.includes("Could not save Miniserver token settings.");
}

async function start(): Promise<void> {
  const current = settings;
  if (!current) return;
  stop();
  const session = generation;
  status = "Reconnecting to the configured Miniserver.";
  let disconnected = false;
  const attemptedToken = current.loxoneTokenValidUntil !== undefined && current.loxoneTokenValidUntil <= Date.now()
    ? undefined : current.loxoneToken;
  try {
    const config = await readLoxberryMiniserver(current.number);
    if (session !== generation) return;
    const next = new LoxoneReadClient(config, current.serial, (events) => {
      if (session === generation) queueEvents(events, current, session);
    }, (reason) => {
      if (session !== generation) return;
      disconnected = true;
      status = reason;
      if (connected) {
        if (requiresAttention(reason)) stop();
        else scheduleReconnect(session);
      }
    }, attemptedToken, async (token, validUntil) => {
      if (session !== generation) throw new Error("Miniserver connection was replaced.");
      const updated = { ...current, loxoneToken: token, loxoneTokenValidUntil: validUntil };
      await saveSettings(updated, session);
      if (settings === current) Object.assign(current, updated);
      if (session !== generation) throw new Error("Miniserver connection was replaced.");
    }, undefined, current.loxoneTokenValidUntil);
    client = next;
    const structure = await next.connect();
    if (session !== generation) return;
    if (disconnected) throw new Error("Miniserver disconnected during synchronization.");
    await post("/api/bridge/inventory", { inventory: structureToInventory(structure, true) }, current);
    await post("/api/bridge/raw", { structure }, current);
    if (session !== generation) return;
    if (disconnected) throw new Error("Miniserver disconnected during synchronization.");
    connected = true;
    ready = true;
    status = "Connected to the Miniserver (read-only).";
    retryDelay = 1000;
    const initial = buffered;
    buffered = [];
    if (initial.length) queueEvents(initial, current, session);
    let missedHeartbeats = 0;
    heartbeat = setInterval(() => {
      void post("/api/bridge/heartbeat", {}, current, 4000).then(() => {
        missedHeartbeats = 0;
      }, (error: unknown) => {
        missedHeartbeats += 1;
        if (missedHeartbeats < 3) return;
        status = error instanceof Error ? error.message : "Gateway heartbeat failed.";
        next.close();
      });
    }, 2000);
  } catch (error) {
    if (session !== generation) return;
    if (error instanceof SavedTokenRejectedError) {
      if (attemptedToken !== current.loxoneToken) {
        status = "Miniserver token changed during reconnect.";
        scheduleReconnect(session);
        return;
      }
      const updated = { ...current };
      delete updated.loxoneToken;
      delete updated.loxoneTokenValidUntil;
      try {
        await saveSettings(updated, session);
      } catch {
        status = "Could not save Miniserver token settings.";
        console.error(`Miniserver connection: ${status}`);
        stop();
        return;
      }
      if (session !== generation) return;
      delete current.loxoneToken;
      delete current.loxoneTokenValidUntil;
      status = "Saved Miniserver token rejected; requesting a new token.";
      scheduleReconnect(session);
      return;
    }
    const failure = error instanceof Error ? error.message : "Miniserver connection failed.";
    status = failure;
    console.error(`Miniserver connection: ${status}`);
    if (requiresAttention(status)) {
      stop();
    } else {
      client?.close();
      status = failure;
      scheduleReconnect(session);
    }
  }
}

async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const path = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
  if (req.method === "GET" && path === "/health") {
    return respond(res, 200, { mode: "miniserver", connected, configured: Boolean(settings), status, number: settings?.number });
  }
  const configMatch = /^\/configuration\/([1-9]\d*)$/u.exec(path);
  if (req.method === "GET" && configMatch) {
    const config = await readLoxberryMiniserver(Number(configMatch[1]));
    return respond(res, 200, { serialAvailable: Boolean(config.serial) });
  }
  if (req.method === "POST" && path === "/pair") {
    const input = await body(req);
    const number = Number(input.number);
    if (!Number.isSafeInteger(number) || number < 1 || typeof input.code !== "string") {
      return respond(res, 400, { error: "Enter a valid LoxBerry Miniserver number and pairing code." });
    }
    const config = await readLoxberryMiniserver(number);
    const manualSerial = typeof input.serial === "string" ? input.serial.replace(/[:\s-]/gu, "").toUpperCase() : "";
    const serial = manualSerial || config.serial || "";
    if (!/^[0-9A-F]{12}$/u.test(serial)) {
      return respond(res, 400, { error: "Enter the 12-digit Miniserver serial to verify the device's identity." });
    }
    const response = await fetch(`${gatewayUrl}/api/bridge/pair`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code: input.code }),
      signal: AbortSignal.timeout(10_000),
    });
    const paired = await response.json() as { token?: unknown; projectId?: unknown };
    if (!response.ok || typeof paired.token !== "string" || typeof paired.projectId !== "string") {
      return respond(res, 400, { error: "Bridge pairing failed." });
    }
    stop();
    settings = { number, serial, token: paired.token, projectId: paired.projectId };
    await mkdir(dataDir, { recursive: true });
    await saveSettings(settings);
    void start();
    return respond(res, 200, { configured: true });
  }
  return respond(res, 404, { error: "Not found." });
}

try {
  const parsed: unknown = JSON.parse(await readFile(settingsPath, "utf8"));
  if (!parsed || typeof parsed !== "object") throw new Error("Invalid saved bridge configuration.");
  const saved = parsed as Record<string, unknown>;
  if (!Number.isSafeInteger(saved.number) || typeof saved.serial !== "string" ||
      typeof saved.token !== "string" || typeof saved.projectId !== "string") {
    throw new Error("Invalid saved bridge configuration.");
  }
  settings = {
    number: Number(saved.number), serial: saved.serial, token: saved.token, projectId: saved.projectId,
    ...(typeof saved.loxoneToken === "string" ? { loxoneToken: saved.loxoneToken } : {}),
    ...(typeof saved.loxoneTokenValidUntil === "number" && Number.isSafeInteger(saved.loxoneTokenValidUntil)
      ? { loxoneTokenValidUntil: saved.loxoneTokenValidUntil } : {}),
  };
  void start();
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
    status = "Could not read the saved bridge configuration.";
    console.error(status);
  }
}

export const server = createServer((req, res) => {
  void handle(req, res).catch(() => respond(res, 500, { error: "The Miniserver bridge request failed. Check LoxBerry settings." }));
});
server.on("close", stop);
server.listen(port, "127.0.0.1", () => console.log(`Read-only Miniserver bridge listening on 127.0.0.1:${port}`));
