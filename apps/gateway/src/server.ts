import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { createHash, randomBytes } from "node:crypto";
import {
  LoxoneInventorySchema,
  MappingDecisionSchema,
  PairingRequestSchema,
  type HouseInventory,
  type LoxoneInventory,
  type MappingDecision,
} from "@houseviewer/contracts";
import { adaptArchitecturalHouse } from "@houseviewer/contracts/houseviewer";
import { matchRooms, type AutomaticMapping } from "@houseviewer/matching";
import { createStore, hashBridgeToken, newBridgeCredentials, type DemoCommand } from "./store.js";
import { projectTelemetry } from "./telemetry.js";
import { isCompatibleSource, resolveSources, sourceKeys } from "./telemetry-sources.js";

const ROOT = resolve(fileURLToPath(new URL("../../../", import.meta.url)));
const PROJECT_ID = process.env.DEMO_PROJECT_ID ?? "fixture-house";
const DATA_DIR = resolve(process.env.DATA_DIR ?? "data");
const DATA_FILE = resolve(DATA_DIR, "gateway-state.json");
const PORT = Number(process.env.GATEWAY_PORT ?? 5180);
const DEMO_AUTH = process.env.DEMO_AUTH !== "false";
const LIVE_MODE = process.env.BRIDGE_MODE === "miniserver";
const EXAMPLE_ORIGINS = new Set(["http://127.0.0.1:5173", "http://localhost:5173"]);

if (process.env.NODE_ENV === "production" && DEMO_AUTH) {
  throw new Error("DEMO_AUTH is not permitted in production. Configure a verified production identity provider.");
}
if (process.env.NODE_ENV === "production") {
  throw new Error("Production HouseViewer authorization is unverified; gateway production mode is disabled.");
}

async function loadJson(path: string): Promise<unknown> {
  return JSON.parse(await readFile(path, "utf8")) as unknown;
}

async function houseFromFixture(changed: boolean): Promise<{ model: unknown; inventory: HouseInventory }> {
  const model = await loadJson(resolve(ROOT, `fixtures/house${changed ? "-revised" : ""}.json`));
  const revisionId = changed ? "fixture-revision-2" : "fixture-revision-1";
  return {
    model,
    inventory: adaptArchitecturalHouse(PROJECT_ID, revisionId, model),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function validPoints(value: unknown): value is Array<{ x: number; z: number }> {
  return Array.isArray(value) && value.every((point: unknown) =>
    isRecord(point) &&
    typeof point.x === "number" && Number.isFinite(point.x) &&
    typeof point.z === "number" && Number.isFinite(point.z),
  );
}

function validateArchitecturalHouse(input: unknown): boolean {
  if (!isRecord(input) || !Array.isArray(input.levels) || !Array.isArray(input.rooms)) return false;
  const levelIds = new Set<string>();
  let renderableFootprintFound = false;
  for (const value of input.levels) {
    if (!isRecord(value) || typeof value.id !== "string" || !value.id.trim()) return false;
    if (value.elevation !== undefined && (typeof value.elevation !== "number" || !Number.isFinite(value.elevation))) return false;
    if (levelIds.has(value.id)) return false;
    levelIds.add(value.id);
    if (value.footprint !== undefined) {
      if (!isRecord(value.footprint) || !validPoints(value.footprint.outer)) return false;
      if (value.footprint.outer.length >= 3) renderableFootprintFound = true;
    }
  }
  if (!levelIds.size) return false;

  let renderableRoomFound = false;
  const roomIds = new Set<string>();
  for (const value of input.rooms) {
    if (!isRecord(value) || typeof value.id !== "string" || !value.id.trim()) return false;
    if (roomIds.has(value.id)) return false;
    roomIds.add(value.id);
    if (typeof value.levelId !== "string" || !levelIds.has(value.levelId)) return false;
    if (value.name !== undefined && typeof value.name !== "string") return false;
    if (value.polygon === undefined) continue;
    if (!validPoints(value.polygon)) return false;
    if (value.polygon.length >= 3) renderableRoomFound = true;
  }
  return renderableFootprintFound || renderableRoomFound;
}

function revisionForHouse(input: unknown): string {
  return `uploaded-${createHash("sha256").update(JSON.stringify(input)).digest("hex").slice(0, 20)}`;
}

const initialLoxone = LoxoneInventorySchema.parse({
  schemaVersion: 1,
  source: "loxone",
  inventoryVersion: "awaiting-bridge",
  rooms: [],
  controls: [],
});
const initialHouse = await houseFromFixture(false);
const store = await createStore(DATA_FILE, {
  projectId: PROJECT_ID,
  currentRevision: "current",
  architecturalHouse: initialHouse.model,
  house: initialHouse.inventory,
  loxone: initialLoxone,
}, (await houseFromFixture(true)).model);
let liveSynchronized = false;
let stateIndex = indexStates(store.state.loxone);
function indexStates(inventory: LoxoneInventory): Map<string, Array<{ control: LoxoneInventory["controls"][number]; meaning: string }>> {
  const index = new Map<string, Array<{ control: LoxoneInventory["controls"][number]; meaning: string }>>();
  for (const control of inventory.controls) {
    for (const [meaning, uuid] of Object.entries(control.stateIds)) {
      const entries = index.get(uuid) ?? [];
      entries.push({ control, meaning });
      index.set(uuid, entries);
    }
  }
  return index;
}
if (LIVE_MODE && store.state.sourceMode !== "miniserver") {
  let savedBridgeToken: string | undefined;
  try {
    const savedBridge: unknown = JSON.parse(await readFile(resolve(DATA_DIR, "miniserver-bridge.json"), "utf8"));
    if (isRecord(savedBridge) && typeof savedBridge.token === "string" && savedBridge.projectId === PROJECT_ID) {
      savedBridgeToken = savedBridge.token;
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const savedPairing = savedBridgeToken && store.state.installations.some((installation) =>
    !installation.revokedAt && installation.projectId === PROJECT_ID && installation.tokenHash === hashBridgeToken(savedBridgeToken),
  );
  if (!savedPairing) {
    store.state.loxone = initialLoxone;
    store.state.states = {};
    store.state.commands = [];
    store.state.installations = [];
  }
  store.state.sourceMode = "miniserver";
}
const initialNow = new Date().toISOString();
for (const control of LIVE_MODE ? [] : store.state.loxone.controls) {
  if (control.capabilities.includes("switch")) {
    store.state.states[control.id] ??= { value: false, updatedAt: initialNow };
  } else if (control.capabilities.includes("temperature")) {
    store.state.states[control.id] ??= { value: 20.5, updatedAt: initialNow };
  }
}
await store.save();

function json(res: ServerResponse, status: number, value: unknown): void {
  const body = JSON.stringify(value);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "content-length": Buffer.byteLength(body),
  });
  res.end(body);
}

async function body(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let byteLength = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    byteLength += buffer.byteLength;
    if (byteLength > 8_000_000) throw new Error("Request body exceeds 8 MB.");
    chunks.push(buffer);
  }
  const raw = Buffer.concat(chunks).toString("utf8");
  return raw ? JSON.parse(raw) as unknown : {};
}

function cors(req: IncomingMessage, res: ServerResponse): boolean {
  const origin = req.headers.origin;
  if (origin && EXAMPLE_ORIGINS.has(origin)) {
    res.setHeader("access-control-allow-origin", origin);
    res.setHeader("vary", "Origin");
    res.setHeader("access-control-allow-methods", "GET, POST, DELETE, OPTIONS");
    res.setHeader("access-control-allow-headers", "content-type, x-demo-role, x-demo-project, authorization");
  }
  if (req.method === "OPTIONS") {
    res.writeHead(204);
    res.end();
    return true;
  }
  return false;
}

function isLoopback(req: IncomingMessage): boolean {
  return ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress ?? "");
}

function requireDemo(req: IncomingMessage, res: ServerResponse, projectId: string, access: "read" | "owner" | "operate"): boolean {
  if (!DEMO_AUTH || !isLoopback(req)) {
    json(res, 503, { error: "Demo identity is loopback-only; production authentication is not configured." });
    return false;
  }
  const role = req.headers["x-demo-role"];
  const scopedProject = req.headers["x-demo-project"];
  if (typeof scopedProject !== "string" || scopedProject !== projectId || projectId !== PROJECT_ID) {
    json(res, 403, { error: "This identity is not authorized for the requested project." });
    return false;
  }
  const allowed = access === "read"
    ? role === "owner" || role === "reader" || role === "operator"
    : access === "owner"
      ? role === "owner"
      : role === "owner" || role === "operator";
  if (!allowed) {
    json(res, 403, { error: "This identity does not have the required permission." });
    return false;
  }
  return true;
}

function activeInstallationForToken(token: string | undefined) {
  if (!token) return undefined;
  const tokenHash = hashBridgeToken(token);
  return store.state.installations.find((installation) =>
    !installation.revokedAt &&
    installation.projectId === PROJECT_ID &&
    installation.tokenHash === tokenHash,
  );
}

function requireBridge(req: IncomingMessage, res: ServerResponse) {
  const token = req.headers.authorization?.replace(/^Bearer\s+/u, "");
  const installation = activeInstallationForToken(token);
  if (!installation) {
    json(res, 401, { error: "Bridge is not paired or has been revoked." });
    return undefined;
  }
  installation.lastSeenAt = new Date().toISOString();
  return installation;
}

function currentHouse(): HouseInventory {
  return store.state.house;
}

function refreshAutomaticMappings(): void {
  const result = matchRooms(
    store.state.house,
    store.state.loxone,
    store.state.decisions,
    store.state.automaticMappings,
  );
  const matchedIds = new Set(result.automatic.map((link) => link.loxoneRoomId));
  const decidedIds = new Set(store.state.decisions.map((decision) => decision.loxoneRoomId));
  const presentLoxoneIds = new Set(store.state.loxone.rooms.map((room) => room.id));
  const retained = store.state.automaticMappings.filter((mapping) =>
    presentLoxoneIds.has(mapping.loxoneRoomId) &&
    !decidedIds.has(mapping.loxoneRoomId) &&
    !matchedIds.has(mapping.loxoneRoomId),
  );
  const latest = result.automatic.map((link) => ({
    loxoneRoomId: link.loxoneRoomId,
    houseRoomIds: link.houseRoomIds,
    revisionLastVerified: store.state.house.revisionId,
  }));
  store.state.automaticMappings = [
    ...retained,
    ...latest.filter((mapping) => !retained.some((entry) => entry.loxoneRoomId === mapping.loxoneRoomId)),
  ];
}

const MAPPING_EXPORT_FORMAT = "houseviewer-loxone-mapping";

function isValidTelemetrySource(key: string, value: unknown): boolean {
  return sourceKeys(store.state.house).includes(key) && typeof value === "string" &&
    (!value || store.state.loxone.controls.some((control) => control.id === value && isCompatibleSource(key, control)));
}

function snapshot() {
  const house = currentHouse();
  const loxone = store.state.loxone;
  const matching = matchRooms(house, loxone, store.state.decisions, store.state.automaticMappings);
  const newestSeen = Math.max(
    0,
    ...store.state.installations
      .filter((entry) => !entry.revokedAt)
      .map((entry) => Date.parse(entry.lastSeenAt ?? "") || 0),
  );
  const connected = newestSeen > 0 && Date.now() - newestSeen < 5_000;
  return {
    projectId: PROJECT_ID,
    house,
    loxone,
    matching,
    decisions: store.state.decisions,
    telemetrySources: store.state.telemetrySources ?? {},
    sourceResolution: resolveSources(house, loxone, [...matching.confirmed, ...matching.automatic], store.state.telemetrySources ?? {}),
    lightExclusions: store.state.lightExclusions ?? [],
    rawStateTimes: Object.fromEntries(Object.entries(store.state.rawStates ?? {}).map(([id, value]) => [id, value.updatedAt])),
    telemetryConnected: !LIVE_MODE || connected && liveSynchronized,
    version: store.state.version,
    bridge: connected ? "connected" : newestSeen ? "stale" : "disconnected",
    mode: LIVE_MODE ? "miniserver" : "simulator",
    states: store.state.states,
    commands: store.state.commands,
    controlsByRoom: Object.fromEntries(loxone.rooms.map((room) => [
      room.id,
      loxone.controls.filter((control) => control.roomId === room.id),
    ])),
  };
}

async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (cors(req, res)) return;
  const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "127.0.0.1"}`);
  const path = url.pathname;
  if (req.method === "GET" && path === "/api/health") {
    json(res, 200, { ok: true, service: "gateway", productionEnabled: false });
    return;
  }
  if (req.method === "POST" && path === "/api/pairings") {
    const parsed = PairingRequestSchema.safeParse(await body(req));
    if (!parsed.success) return json(res, 400, { error: "Invalid pairing request." });
    if (!requireDemo(req, res, parsed.data.projectId, "owner")) return;
    store.state.pairings = store.state.pairings.filter((entry) => Date.parse(entry.expiresAt) > Date.now());
    const code = randomPairingCode();
    const expiresAt = new Date(Date.now() + 5 * 60_000).toISOString();
    store.state.pairings.push({ code, projectId: parsed.data.projectId, expiresAt });
    await store.save();
    json(res, 201, { code, expiresAt, projectId: parsed.data.projectId });
    return;
  }

  if (req.method === "POST" && path === "/api/bridge/pair") {
    if (!isLoopback(req)) return json(res, 403, { error: "Demo pairing is loopback-only." });
    const input = await body(req) as { code?: unknown };
    const code = typeof input.code === "string" ? input.code : "";
    const index = store.state.pairings.findIndex((entry) => entry.code === code);
    if (index < 0) return json(res, 404, { error: "Pairing code is invalid, expired, or already used." });
    const pairing = store.state.pairings[index]!;
    if (Date.parse(pairing.expiresAt) <= Date.now()) {
      store.state.pairings.splice(index, 1);
      await store.save();
      return json(res, 410, { error: "Pairing code expired." });
    }
    store.state.pairings.splice(index, 1);
    const credentials = newBridgeCredentials();
    const installationId = `installation-${randomPairingCode()}`;
    store.state.installations = store.state.installations.filter((entry) => entry.revokedAt);
    store.state.installations.push({
      id: installationId,
      projectId: pairing.projectId,
      tokenHash: credentials.tokenHash,
      ...(!LIVE_MODE ? { lastSeenAt: new Date().toISOString() } : {}),
    });
    store.state.version += 1;
    await store.save();
    json(res, 200, { installationId, projectId: pairing.projectId, token: credentials.token });
    return;
  }

  const projectPath = path.match(/^\/api\/projects\/([^/]+)(?:\/(.*))?$/u);
  if (projectPath) {
    const projectId = decodeURIComponent(projectPath[1]!);
    const resource = projectPath[2] ?? "";
    if (resource === "snapshot" && req.method === "GET") {
      if (!requireDemo(req, res, projectId, "read")) return;
      if (url.searchParams.get("revision") === "changed" && store.state.currentRevision === "current") {
        json(res, 409, { error: "Load the changed fixture using the owner action before reading it." });
        return;
      }
      json(res, 200, snapshot());
      return;
    }
    if (resource === "miniserver-data" && req.method === "GET" && LIVE_MODE) {
      if (!requireDemo(req, res, projectId, "owner")) return;
      return json(res, 200, { structure: store.state.rawStructure ?? null, states: store.state.rawStates ?? {} });
    }
    if (resource === "telemetry" && req.method === "GET") {
      if (!requireDemo(req, res, projectId, "read")) return;
      const current = snapshot();
      const data = projectTelemetry(store.state, [...current.matching.confirmed, ...current.matching.automatic],
        LIVE_MODE && liveSynchronized && current.bridge === "connected");
      return json(res, 200, data);
    }
    if (resource === "mapping" && req.method === "GET") {
      if (!requireDemo(req, res, projectId, "owner")) return;
      const current = snapshot();
      const telemetryKeys = sourceKeys(current.house);
      return json(res, 200, {
        format: MAPPING_EXPORT_FORMAT,
        version: 1,
        exportedAt: new Date().toISOString(),
        decisions: store.state.decisions,
        telemetrySources: store.state.telemetrySources ?? {},
        resolvedAutomaticSources: Object.fromEntries(Object.entries(current.sourceResolution)
          .filter(([, resolution]) => resolution.status === "automatic")
          .map(([key, resolution]) => [key, resolution.sourceIds])),
        lightExclusions: store.state.lightExclusions ?? [],
        automaticMappings: store.state.automaticMappings,
        inventory: {
          houseviewer: {
            ...current.house,
            rooms: current.house.rooms.map(({ polygon: _polygon, ...room }) => room),
          },
          loxone: current.loxone,
        },
        matching: current.matching,
        telemetryOptions: Object.fromEntries(telemetryKeys.map((key) => [
          key,
          current.loxone.controls.filter((control) => isValidTelemetrySource(key, control.id)).map((control) => control.id),
        ])),
      });
    }
    if (resource === "mapping/import" && req.method === "POST") {
      if (!requireDemo(req, res, projectId, "owner")) return;
      const input = await body(req);
      if (!isRecord(input) || input.format !== MAPPING_EXPORT_FORMAT || input.version !== 1 ||
        !Array.isArray(input.decisions) || !isRecord(input.telemetrySources)) {
        return json(res, 400, { error: "This is not a HouseViewer mapping export (format houseviewer-loxone-mapping, version 1)." });
      }
      const skipped: string[] = [];
      const houseRoomIds = new Set(store.state.house.rooms.map((room) => room.id));
      const linked = new Set<string>();
      const decisions: MappingDecision[] = [];
      const seen = new Set<string>();
      for (const entry of input.decisions) {
        const parsed = MappingDecisionSchema.safeParse(entry);
        if (!parsed.success) { skipped.push("Invalid mapping entry"); continue; }
        const decision = parsed.data;
        if (!store.state.loxone.rooms.some((room) => room.id === decision.loxoneRoomId)) {
          skipped.push(`Loxone room ${decision.loxoneRoomId} is not present on this Miniserver`);
          continue;
        }
        if (seen.has(decision.loxoneRoomId)) { skipped.push(`Duplicate entry for ${decision.loxoneRoomId}`); continue; }
        if (decision.kind === "link") {
          if (!decision.houseRoomIds.length || decision.houseRoomIds.some((id) => !houseRoomIds.has(id) || linked.has(id))) {
            skipped.push(`Link for ${decision.loxoneRoomId} refers to unknown or already linked HouseViewer rooms`);
            continue;
          }
          decision.houseRoomIds.forEach((id) => linked.add(id));
        }
        seen.add(decision.loxoneRoomId);
        decisions.push({ ...decision, revisionLastVerified: store.state.house.revisionId });
      }
      const sources: Record<string, string> = {};
      for (const [key, value] of Object.entries(input.telemetrySources)) {
        if (isValidTelemetrySource(key, value)) { if (value) sources[key] = value as string; }
        else skipped.push(`Telemetry source ${key} (${String(value)}) is missing or incompatible`);
      }
      if (input.lightExclusions !== undefined && (!Array.isArray(input.lightExclusions) ||
        input.lightExclusions.some((id: unknown) => typeof id !== "string"))) {
        return json(res, 400, { error: "Invalid light exclusions." });
      }
      const lightExclusions = (input.lightExclusions ?? []).filter((id: string) => {
        if (store.state.loxone.controls.some((control) => control.id === id)) return true;
        skipped.push(`Light exclusion ${id}: control is missing`);
        return false;
      }) as string[];
      if (input.automaticMappings !== undefined && !Array.isArray(input.automaticMappings)) {
        return json(res, 400, { error: "Invalid automatic mappings." });
      }
      const automaticMappings: AutomaticMapping[] = [];
      for (const entry of input.automaticMappings ?? []) {
        if (!isRecord(entry) || typeof entry.loxoneRoomId !== "string" ||
          !Array.isArray(entry.houseRoomIds) || !entry.houseRoomIds.length ||
          typeof entry.revisionLastVerified !== "string" ||
          !store.state.loxone.rooms.some((room) => room.id === entry.loxoneRoomId) ||
          seen.has(entry.loxoneRoomId) ||
          entry.houseRoomIds.some((id: unknown) => typeof id !== "string" ||
            linked.has(id) || !store.state.house.rooms.some((room) => room.id === id && room.identityIsDurable))) {
          skipped.push("Invalid or conflicting automatic room mapping");
          continue;
        }
        const ids = entry.houseRoomIds as string[];
        seen.add(entry.loxoneRoomId);
        ids.forEach((id) => linked.add(id));
        automaticMappings.push({ loxoneRoomId: entry.loxoneRoomId, houseRoomIds: ids, revisionLastVerified: entry.revisionLastVerified });
      }
      if (skipped.length && !decisions.length && !automaticMappings.length && !Object.keys(sources).length) {
        return json(res, 400, { error: "Nothing in this file matches this house and Miniserver.", skipped });
      }
      store.state.decisions = decisions;
      store.state.telemetrySources = sources;
      store.state.lightExclusions = lightExclusions;
      store.state.automaticMappings = automaticMappings;
      refreshAutomaticMappings();
      store.state.version += 1;
      await store.save();
      return json(res, 200, { ...snapshot(), imported: { decisions: decisions.length, automaticMappings: automaticMappings.length, telemetrySources: Object.keys(sources).length, skipped } });
    }
    if (resource === "telemetry-sources" && req.method === "POST") {
      if (!requireDemo(req, res, projectId, "owner")) return;
      const input = await body(req);
      if (!isRecord(input) || input.expectedVersion !== store.state.version || !isRecord(input.sources)) {
        return json(res, 409, { error: "Inventory changed or source selection is invalid." });
      }
      const sources: Record<string, string> = {};
      for (const [key, value] of Object.entries(input.sources)) {
        if (!isValidTelemetrySource(key, value)) return json(res, 400, { error: "Invalid telemetry source selection." });
        if (value) sources[key] = value as string;
      }
      if (input.lightExclusions !== undefined) {
        if (!Array.isArray(input.lightExclusions) || input.lightExclusions.some((id: unknown) =>
          typeof id !== "string" || !store.state.loxone.controls.some((control) => control.id === id))) {
          return json(res, 400, { error: "Invalid light exclusion." });
        }
        store.state.lightExclusions = [...new Set(input.lightExclusions as string[])];
      }
      store.state.telemetrySources = sources;
      store.state.version += 1;
      await store.save();
      return json(res, 200, snapshot());
    }
    if (resource === "house" && req.method === "GET") {
      if (!requireDemo(req, res, projectId, "read")) return;
      json(res, 200, {
        architecturalHouse: store.state.architecturalHouse,
        revisionId: store.state.house.revisionId,
      });
      return;
    }
    if (resource === "house" && req.method === "POST") {
      if (!requireDemo(req, res, projectId, "owner")) return;
      const input = await body(req) as { expectedVersion?: unknown; architecturalHouse?: unknown };
      if (input.expectedVersion !== store.state.version) {
        json(res, 409, { error: "Inventory changed in another tab. Refresh and retry.", version: store.state.version });
        return;
      }
      if (!validateArchitecturalHouse(input.architecturalHouse)) {
        return json(res, 400, { error: "The JSON must contain valid levels and at least one level footprint or room polygon with three valid points." });
      }
      const revisionId = revisionForHouse(input.architecturalHouse);
      const nextHouse = adaptArchitecturalHouse(PROJECT_ID, revisionId, input.architecturalHouse);

      const backupPath = resolve(DATA_DIR, "architectural-house.json.bak");
      await writeFile(backupPath, JSON.stringify(store.state.architecturalHouse, null, 2), { mode: 0o600 });
      store.state.architecturalHouse = input.architecturalHouse;
      store.state.currentRevision = "current";
      store.state.house = nextHouse;
      refreshAutomaticMappings();
      store.state.version += 1;
      await store.save();
      json(res, 200, snapshot());
      return;
    }
    if (resource === "decisions" && req.method === "POST") {
      if (!requireDemo(req, res, projectId, "owner")) return;
      const input = await body(req) as { expectedVersion?: unknown; decision?: unknown };
      if (input.expectedVersion !== store.state.version) {
        json(res, 409, { error: "Inventory changed in another tab. Refresh and retry.", version: store.state.version });
        return;
      }
      const parsed = MappingDecisionSchema.safeParse(input.decision);
      if (!parsed.success) return json(res, 400, { error: "Invalid mapping decision." });
      const decision = parsed.data;
      if (!store.state.loxone.rooms.some((room) => room.id === decision.loxoneRoomId)) {
        return json(res, 404, { error: "Loxone room is no longer present." });
      }
      if (decision.kind === "link") {
        const roomIds = new Set(store.state.house.rooms.map((room) => room.id));
        if (!decision.houseRoomIds.length || decision.houseRoomIds.some((id) => !roomIds.has(id))) {
          return json(res, 400, { error: "Choose one or more current HouseViewer rooms." });
        }
      }
      const conflict = store.state.decisions.find((entry) =>
        entry.loxoneRoomId !== decision.loxoneRoomId &&
        entry.kind === "link" &&
        entry.houseRoomIds.some((id) => decision.houseRoomIds.includes(id)),
      );
      if (decision.kind === "link" && conflict) {
        return json(res, 409, { error: "That room is already linked. Use a shared-zone choice only for controls that should be shared." });
      }
      store.state.decisions = store.state.decisions.filter((entry) => entry.loxoneRoomId !== decision.loxoneRoomId);
      store.state.decisions.push({ ...decision, revisionLastVerified: store.state.house.revisionId });
      store.state.automaticMappings = store.state.automaticMappings.filter((entry) => entry.loxoneRoomId !== decision.loxoneRoomId);
      refreshAutomaticMappings();
      store.state.version += 1;
      await store.save();
      json(res, 200, snapshot());
      return;
    }
    const undoPath = resource.match(/^decisions\/([^/]+)$/u);
    if (undoPath && req.method === "DELETE") {
      if (!requireDemo(req, res, projectId, "owner")) return;
      const input = await body(req) as { expectedVersion?: unknown };
      if (input.expectedVersion !== store.state.version) {
        json(res, 409, { error: "Inventory changed in another tab. Refresh and retry.", version: store.state.version });
        return;
      }
      const id = decodeURIComponent(undoPath[1]!);
      store.state.decisions = store.state.decisions.filter((entry) => entry.loxoneRoomId !== id);
      refreshAutomaticMappings();
      store.state.version += 1;
      await store.save();
      json(res, 200, snapshot());
      return;
    }
    if (resource === "house/revision" && req.method === "POST") {
      if (!requireDemo(req, res, projectId, "owner")) return;
      const input = await body(req) as { revision?: unknown; expectedVersion?: unknown };
      if (input.expectedVersion !== store.state.version) {
        json(res, 409, { error: "Inventory changed in another tab. Refresh and retry.", version: store.state.version });
        return;
      }
      if (input.revision !== "current" && input.revision !== "changed") {
        return json(res, 400, { error: "Unknown fixture revision." });
      }
      store.state.currentRevision = input.revision;
      const revision = await houseFromFixture(input.revision === "changed");
      store.state.architecturalHouse = revision.model;
      store.state.house = revision.inventory;
      const currentRoomIds = new Set(store.state.house.rooms.filter((room) => room.identityIsDurable).map((room) => room.id));
      store.state.decisions = store.state.decisions.map((decision) => {
        const stillValid = decision.kind !== "link" || decision.houseRoomIds.every((id) => currentRoomIds.has(id));
        return stillValid
          ? { ...decision, revisionLastVerified: store.state.house.revisionId }
          : decision;
      });
      refreshAutomaticMappings();
      store.state.version += 1;
      await store.save();
      json(res, 200, snapshot());
      return;
    }
    if (resource === "commands" && req.method === "POST") {
      if (!requireDemo(req, res, projectId, "operate")) return;
      if (LIVE_MODE) return json(res, 403, { error: "Miniserver mode is read-only." });
      const input = await body(req) as { requestId?: unknown; controlId?: unknown; desiredState?: unknown; expiresAt?: unknown };
      const controlId = typeof input.controlId === "string" ? input.controlId : "";
      const control = store.state.loxone.controls.find((item) => item.id === controlId);
      const expiresAt = typeof input.expiresAt === "string" ? Date.parse(input.expiresAt) : Number.NaN;
      if (
        typeof input.requestId !== "string" ||
        typeof input.desiredState !== "boolean" ||
        !control?.capabilities.includes("switch") ||
        !control.actionIds.on ||
        !control.actionIds.off ||
        !Number.isFinite(expiresAt) ||
        expiresAt <= Date.now() ||
        expiresAt > Date.now() + 10_000
      ) {
        return json(res, 400, { error: "Only a supported switch desired-state command expiring within 10 seconds is accepted." });
      }
      if (store.state.commands.some((command) => command.requestId === input.requestId)) {
        return json(res, 409, { error: "Request ID has already been used." });
      }
      const command: DemoCommand = {
        requestId: input.requestId,
        projectId,
        controlId,
        desiredState: input.desiredState,
        expiresAt: new Date(expiresAt).toISOString(),
        status: "pending",
        createdAt: new Date().toISOString(),
      };
      store.state.commands.push(command);
      await store.save();
      json(res, 202, { requestId: command.requestId, status: command.status, expiresAt: command.expiresAt });
      return;
    }
    if (resource === "installations/revoke" && req.method === "POST") {
      if (!requireDemo(req, res, projectId, "owner")) return;
      for (const installation of store.state.installations) {
        if (installation.projectId === projectId && !installation.revokedAt) installation.revokedAt = new Date().toISOString();
      }
      store.state.version += 1;
      await store.save();
      json(res, 200, { revoked: true, version: store.state.version });
      return;
    }
  }

  const bridgeToken = req.headers.authorization?.replace(/^Bearer\s+/u, "");
  const installation = activeInstallationForToken(bridgeToken);
  if (path.startsWith("/api/bridge/") && path !== "/api/bridge/pair") {
    if (!installation) return json(res, 401, { error: "Bridge is not paired or has been revoked." });
    const lastSeen = Date.parse(installation.lastSeenAt ?? "");
    if (LIVE_MODE && (!Number.isFinite(lastSeen) || Date.now() - lastSeen >= 5_000)) {
      liveSynchronized = false;
    }
    if (LIVE_MODE && path === "/api/bridge/inventory" && req.method === "POST") {
      liveSynchronized = false;
    }
    installation.lastSeenAt = new Date().toISOString();
    if (path === "/api/bridge/heartbeat" && req.method === "POST") {
      if (LIVE_MODE && !liveSynchronized) {
        return json(res, 409, { error: "Miniserver session must reconnect and synchronize." });
      }
      store.saveSoon();
      json(res, 200, { ok: true });
      return;
    }
    if (path === "/api/bridge/inventory" && req.method === "POST") {
      const input = await body(req) as { inventory?: unknown };
      const valid = LoxoneInventorySchema.safeParse(input.inventory);
      if (!valid.success) return json(res, 400, { error: "Invalid Loxone inventory payload." });
      store.state.loxone = valid.data as LoxoneInventory;
      stateIndex = indexStates(store.state.loxone);
      refreshAutomaticMappings();
      store.state.version += 1;
      await store.save();
      json(res, 200, { ok: true, version: store.state.version });
      return;
    }
    if (path === "/api/bridge/commands" && req.method === "GET") {
      if (LIVE_MODE) return json(res, 403, { error: "Miniserver mode is read-only." });
      const commands: DemoCommand[] = [];
      for (const command of store.state.commands) {
        if (command.status === "pending" && Date.parse(command.expiresAt) <= Date.now()) command.status = "unknown";
        else if (command.status === "pending") commands.push(command);
      }
      await store.save();
      json(res, 200, { commands });
      return;
    }
    if (path === "/api/bridge/raw" && req.method === "POST" && LIVE_MODE) {
      const input = await body(req) as { structure?: unknown; events?: unknown };
      if (input.structure === undefined && !liveSynchronized) {
        return json(res, 409, { error: "Miniserver session must reconnect and synchronize." });
      }
      if (input.structure !== undefined) {
        if (!isRecord(input.structure) || !isRecord(input.structure.rooms) || !isRecord(input.structure.controls)) {
          return json(res, 400, { error: "Invalid Miniserver structure." });
        }
        store.state.rawStructure = input.structure;
        store.state.rawStates = {};
        store.state.states = {};
        liveSynchronized = true;
      }
      if (input.events !== undefined) {
        if (!Array.isArray(input.events) || input.events.length > 10_000) {
          return json(res, 400, { error: "Invalid Miniserver events." });
        }
        const now = new Date().toISOString();
        store.state.rawStates ??= {};
        for (const event of input.events) {
          if (!isRecord(event) || typeof event.id !== "string" || !event.id || typeof event.type !== "string") {
            return json(res, 400, { error: "Invalid Miniserver event." });
          }
          store.state.rawStates[event.id] = { event, updatedAt: now };
          if (event.type === "value" && typeof event.value === "number" && Number.isFinite(event.value)) {
            for (const { control, meaning } of stateIndex.get(event.id) ?? []) {
              const primary = control.stateIds.active ? "active" : "value";
              if (meaning === primary) {
                const value = control.type === "Switch" ? event.value !== 0 : event.value;
                store.state.states[control.id] = { value, updatedAt: now };
              }
            }
          }
        }
      }
      store.saveSoon();
      return json(res, 200, { ok: true });
    }
    if (path === "/api/bridge/state" && req.method === "POST") {
      const input = await body(req) as {
        controlId?: unknown;
        value?: unknown;
        requestId?: unknown;
      };
      const controlId = typeof input.controlId === "string" ? input.controlId : "";
      const control = store.state.loxone.controls.find((item) => item.id === controlId);
      const allowedValue = typeof input.value === "boolean" || (typeof input.value === "number" && Number.isFinite(input.value));
      if (!control || !allowedValue) return json(res, 400, { error: "Unsupported state update." });
      store.state.states[controlId] = { value: input.value as boolean | number, updatedAt: new Date().toISOString() };
      if (typeof input.requestId === "string") {
        const command = store.state.commands.find((entry) => entry.requestId === input.requestId);
        if (command && command.status === "pending" && Date.parse(command.expiresAt) > Date.now() && command.controlId === controlId && command.desiredState === input.value) {
          command.status = "confirmed";
        }
      }
      await store.save();
      json(res, 200, { ok: true });
      return;
    }
  }

  json(res, 404, { error: "Not found." });
}

function randomPairingCode(): string {
  return randomBytes(5).toString("hex").toUpperCase();
}

const server = createServer((req, res) => {
  void handle(req, res).catch((error: unknown) => {
    const message = error instanceof Error ? error.message : "Unexpected gateway error.";
    json(res, 500, { error: message });
  });
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`Gateway listening on http://127.0.0.1:${PORT} (demo mode, loopback only)`);
});

export { server, store, snapshot };
