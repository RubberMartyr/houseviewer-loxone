import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { StructureFileAdapter } from "./loxone.js";
import type { LoxoneInventory } from "@houseviewer/contracts";

const PORT = Number(process.env.BRIDGE_PORT ?? 5181);
const GATEWAY_URL = process.env.GATEWAY_URL ?? "http://127.0.0.1:5180";
const DATA_DIR = resolve(process.env.DATA_DIR ?? "data");
const TOKEN_FILE = resolve(DATA_DIR, "bridge-token.json");
const SIMULATOR_STATE_FILE = resolve(DATA_DIR, "simulator-state.json");
const FIXTURE = resolve(fileURLToPath(new URL("../../../fixtures/loxone-structure.json", import.meta.url)));
const ORIGINS = new Set(["http://127.0.0.1:5173", "http://localhost:5173"]);

type SimState = Record<string, boolean | number>;
type BridgeToken = { token: string; installationId: string; projectId: string };
let credentials: BridgeToken | undefined;
let inventory: LoxoneInventory | undefined;
let simState: SimState = {};
let pollTimer: NodeJS.Timeout | undefined;
let retryDelay = 500;
let lastSnapshotAt = 0;

if (process.env.NODE_ENV === "production") {
  throw new Error("The demo bridge cannot run in production. Real Gen 1 transport/authentication is not implemented.");
}

const adapter = new StructureFileAdapter(process.env.LOXONE_STRUCTURE_FILE ?? FIXTURE);

function json(res: ServerResponse, status: number, value: unknown): void {
  const body = JSON.stringify(value);
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "content-length": Buffer.byteLength(body) });
  res.end(body);
}

function applyCors(req: IncomingMessage, res: ServerResponse): boolean {
  const origin = req.headers.origin;
  if (origin && ORIGINS.has(origin)) {
    res.setHeader("access-control-allow-origin", origin);
    res.setHeader("vary", "Origin");
    res.setHeader("access-control-allow-methods", "GET, POST, OPTIONS");
    res.setHeader("access-control-allow-headers", "content-type");
  }
  if (req.method === "OPTIONS") {
    res.writeHead(204);
    res.end();
    return true;
  }
  return false;
}

async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  let raw = "";
  for await (const chunk of req) {
    raw += chunk.toString();
    if (raw.length > 32_000) throw new Error("Request body exceeds 32 KB.");
  }
  return raw ? JSON.parse(raw) as Record<string, unknown> : {};
}

async function saveSimulatorState(): Promise<void> {
  await mkdir(dirname(SIMULATOR_STATE_FILE), { recursive: true });
  await writeFile(SIMULATOR_STATE_FILE, JSON.stringify(simState, null, 2), { mode: 0o600 });
}

async function gateway(path: string, method: "GET" | "POST", payload?: unknown): Promise<Response> {
  if (!credentials) throw new Error("Bridge is not paired.");
  return fetch(`${GATEWAY_URL}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${credentials.token}`,
      ...(payload ? { "content-type": "application/json" } : {}),
    },
    ...(payload ? { body: JSON.stringify(payload) } : {}),
  });
}

async function publishInventory(): Promise<void> {
  if (!credentials || !inventory) return;
  const result = await gateway("/api/bridge/inventory", "POST", { inventory });
  if (!result.ok) throw new Error(`Gateway rejected the inventory (${result.status}).`);
  const initial: SimState = {};
  for (const control of inventory.controls) {
    if (control.capabilities.includes("switch")) initial[control.id] ??= false;
    else if (control.capabilities.includes("temperature")) initial[control.id] ??= 20.5;
  }
  simState = { ...initial, ...simState };
  await saveSimulatorState();
  for (const [controlId, value] of Object.entries(simState)) {
    await gateway("/api/bridge/state", "POST", { controlId, value });
  }
}

async function pollCommands(): Promise<void> {
  if (!credentials || !inventory) return;
  try {
    const heartbeat = await gateway("/api/bridge/heartbeat", "POST", {});
    if (!heartbeat.ok) throw new Error(`Gateway heartbeat failed (${heartbeat.status}).`);
    const response = await gateway("/api/bridge/commands", "GET");
    if (!response.ok) throw new Error(`Gateway command poll failed (${response.status}).`);
    const data = await response.json() as { commands: Array<{
      requestId: string;
      controlId: string;
      desiredState: boolean;
      expiresAt: string;
    }> };
    for (const command of data.commands) {
      if (Date.parse(command.expiresAt) <= Date.now()) continue;
      const control = inventory.controls.find((item) => item.id === command.controlId);
      if (!control?.capabilities.includes("switch")) continue;
      simState[command.controlId] = command.desiredState;
      await saveSimulatorState();
      await gateway("/api/bridge/state", "POST", {
        controlId: command.controlId,
        value: command.desiredState,
        requestId: command.requestId,
      });
    }
    if (Date.now() - lastSnapshotAt >= 2500) {
      for (const [controlId, value] of Object.entries(simState)) {
        await gateway("/api/bridge/state", "POST", { controlId, value });
      }
      lastSnapshotAt = Date.now();
    }
    retryDelay = 500;
  } catch (error) {
    const message = error instanceof Error ? error.message : "Bridge connection failed.";
    console.error(`Bridge connection: ${message}`);
    retryDelay = Math.min(15_000, retryDelay * 2);
  }
  schedulePoll(retryDelay);
}

function schedulePoll(delay = 500): void {
  if (pollTimer) clearTimeout(pollTimer);
  if (credentials) pollTimer = setTimeout(() => void pollCommands(), delay);
}

async function pair(code: string): Promise<BridgeToken> {
  const result = await fetch(`${GATEWAY_URL}/api/bridge/pair`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code }),
  });
  const data = await result.json() as Record<string, unknown>;
  if (!result.ok || typeof data.token !== "string") {
    throw new Error(typeof data.error === "string" ? data.error : "Pairing failed.");
  }
  const paired = {
    token: data.token,
    installationId: String(data.installationId),
    projectId: String(data.projectId),
  };
  credentials = paired;
  await mkdir(DATA_DIR, { recursive: true });
  await writeFile(TOKEN_FILE, JSON.stringify(paired), { mode: 0o600 });
  inventory = await adapter.readInventory();
  await publishInventory();
  schedulePoll();
  return paired;
}

async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (applyCors(req, res)) return;
  const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "127.0.0.1"}`);
  if (req.method === "GET" && url.pathname === "/health") {
    json(res, 200, { ok: true, connected: Boolean(credentials), mode: "simulator" });
    return;
  }
  if (req.method === "POST" && url.pathname === "/pair") {
    const input = await readBody(req);
    if (typeof input.code !== "string") return json(res, 400, { error: "Pairing code is required." });
    const paired = await pair(input.code);
    json(res, 200, { connected: true, projectId: paired.projectId });
    return;
  }
  if (req.method === "POST" && url.pathname === "/simulate-switch") {
    const input = await readBody(req);
    const controlId = typeof input.controlId === "string" ? input.controlId : "";
    const control = inventory?.controls.find((item) => item.id === controlId);
    if (!credentials || !control?.capabilities.includes("switch")) {
      return json(res, 403, { error: "Only a paired simulator's known switch can be changed." });
    }
    const value = !(simState[controlId] === true);
    simState[controlId] = value;
    await saveSimulatorState();
    const result = await gateway("/api/bridge/state", "POST", { controlId, value });
    if (!result.ok) return json(res, 502, { error: "Gateway did not accept the state update." });
    json(res, 200, { controlId, value });
    return;
  }
  json(res, 404, { error: "Not found." });
}

try {
  credentials = JSON.parse(await readFile(TOKEN_FILE, "utf8")) as BridgeToken;
  inventory = await adapter.readInventory();
  try {
    simState = JSON.parse(await readFile(SIMULATOR_STATE_FILE, "utf8")) as SimState;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  await publishInventory();
  schedulePoll();
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
    console.error(error instanceof Error ? error.message : "Bridge initialization failed.");
  }
  if (credentials) schedulePoll(retryDelay);
}

const server = createServer((req, res) => {
  void handle(req, res).catch((error: unknown) => {
    const message = error instanceof Error ? error.message : "Unexpected bridge error.";
    json(res, 500, { error: message });
  });
});
server.listen(PORT, "127.0.0.1", () => {
  console.log(`Bridge simulator listening on http://127.0.0.1:${PORT} (loopback only)`);
});

export { server };
