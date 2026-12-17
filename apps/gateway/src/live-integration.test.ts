import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { structureToInventory } from "../../bridge/src/loxone.js";
import { parseEventTable } from "../../bridge/src/loxone-events.js";

let dir = "";
let url = "";
let runtime: typeof import("./server.js");
const projectId = "fixture-house";
const owner = { "content-type": "application/json", "x-demo-project": projectId, "x-demo-role": "owner" };

describe("read-only Miniserver gateway", () => {
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "houseviewer-live-test-"));
    process.env.DATA_DIR = dir;
    process.env.GATEWAY_PORT = "0";
    process.env.DEMO_AUTH = "true";
    process.env.DEMO_PROJECT_ID = projectId;
    process.env.BRIDGE_MODE = "miniserver";
    runtime = await import("./server.js");
    await new Promise<void>((ready) => runtime.server.listening ? ready() : runtime.server.once("listening", ready));
    const address = runtime.server.address();
    if (!address || typeof address === "string") throw new Error("Gateway did not start.");
    url = `http://127.0.0.1:${address.port}`;
  });

  afterAll(async () => {
    if (runtime?.server.listening) await new Promise<void>((done, reject) => runtime.server.close((error) => error ? reject(error) : done()));
    delete process.env.BRIDGE_MODE;
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it("only reports a live connection after data arrives and blocks switch commands", async () => {
    const pairing = await fetch(`${url}/api/pairings`, { method: "POST", headers: owner, body: JSON.stringify({ projectId }) });
    const { code } = await pairing.json() as { code: string };
    const paired = await fetch(`${url}/api/bridge/pair`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code }),
    });
    const { token } = await paired.json() as { token: string };
    const first = await fetch(`${url}/api/projects/${projectId}/snapshot`, { headers: owner });
    expect(await first.json()).toMatchObject({ bridge: "disconnected", mode: "miniserver", states: {} });

    const headers = { "content-type": "application/json", authorization: `Bearer ${token}` };
    const inventory = {
      schemaVersion: 1, source: "loxone", inventoryVersion: "test",
      rooms: [{ id: "room", name: "Kitchen" }],
      controls: [{ id: "light", name: "Light", type: "Switch", roomId: "room", stateIds: { active: "state-1" }, capabilities: ["switch"], actionIds: { on: "On", off: "Off" } }],
    };
    expect((await fetch(`${url}/api/bridge/inventory`, { method: "POST", headers, body: JSON.stringify({ inventory }) })).status).toBe(200);
    const structure = { rooms: { room: { name: "Kitchen" } }, controls: {}, cats: { a: { name: "category" } } };
    expect((await fetch(`${url}/api/bridge/raw`, { method: "POST", headers, body: JSON.stringify({ structure }) })).status).toBe(200);
    const events = [{ id: "state-1", type: "value", value: 1 }, { id: "text-1", type: "text", value: "Hello", icon: "icon" }];
    expect((await fetch(`${url}/api/bridge/raw`, { method: "POST", headers, body: JSON.stringify({ events }) })).status).toBe(200);
    const snapshot = await fetch(`${url}/api/projects/${projectId}/snapshot`, { headers: owner });
    expect(await snapshot.json()).toMatchObject({ bridge: "connected", states: { light: { value: true } } });
    const raw = await fetch(`${url}/api/projects/${projectId}/miniserver-data`, { headers: owner });
    expect(await raw.json()).toMatchObject({ structure, states: { "text-1": { event: events[1] } } });
    const operate = await fetch(`${url}/api/projects/${projectId}/commands`, {
      method: "POST", headers: owner, body: JSON.stringify({ controlId: "light", desiredState: false }),
    });
    expect(operate.status).toBe(403);
    expect((await fetch(`${url}/api/bridge/commands`, { headers })).status).toBe(403);
  });

  it("projects individual live states through the authorized telemetry endpoint", async () => {
    const uuid = (number: number) => `${number.toString(16).padStart(8, "0")}-0000-0000-0000000000000000`;
    const valueEvents = (values: Array<[number, number]>) => {
      const buffer = Buffer.alloc(values.length * 24);
      values.forEach(([id, value], index) => {
        buffer.writeUInt32LE(id, index * 24);
        buffer.writeDoubleLE(value, index * 24 + 16);
      });
      return parseEventTable(2, buffer);
    };
    const textEvent = (id: number, value: string) => {
      const text = Buffer.from(value);
      const buffer = Buffer.alloc(36 + Math.ceil(text.length / 4) * 4);
      buffer.writeUInt32LE(id);
      buffer.writeUInt32LE(99, 16);
      buffer.writeUInt32LE(text.length, 32);
      text.copy(buffer, 36);
      return parseEventTable(3, buffer);
    };
    const pairing = await fetch(`${url}/api/pairings`, { method: "POST", headers: owner, body: JSON.stringify({ projectId }) });
    const { code } = await pairing.json() as { code: string };
    const paired = await fetch(`${url}/api/bridge/pair`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code }),
    });
    const { token } = await paired.json() as { token: string };
    const bridgeHeaders = { "content-type": "application/json", authorization: `Bearer ${token}` };
    expect((await fetch(`${url}/api/bridge/heartbeat`, { method: "POST", headers: bridgeHeaders, body: "{}" })).status).toBe(409);
    const structure = {
      rooms: { kitchen: { name: "Keuken" } },
      controls: {
        thermostat: { type: "IRoomControllerV2", room: "kitchen", uuidAction: uuid(50), states: { tempActual: uuid(1), tempTarget: uuid(2), comfortTemperature: uuid(3) } },
        climate: { type: "ClimateController", states: { controls: uuid(5) } },
        door: { type: "Intercom", states: { bell: uuid(4) } },
      },
    };
    const post = (path: string, value: unknown) => fetch(`${url}${path}`, { method: "POST", headers: bridgeHeaders, body: JSON.stringify(value) });
    expect((await post("/api/bridge/inventory", { inventory: structureToInventory(structure, true) })).status).toBe(200);
    expect((await post("/api/bridge/raw", { structure })).status).toBe(200);
    const events = [
      ...valueEvents([[1, 20.4], [2, 18], [3, 21.5], [4, 1]]),
      ...textEvent(5, '[{"uuid":"' + uuid(50) + '","demand":1}]'),
    ];
    expect((await post("/api/bridge/raw", { events })).status).toBe(200);
    const response = await fetch(`${url}/api/projects/${projectId}/telemetry`, { headers: owner });
    const telemetry = await response.json() as { rooms: Array<{ roomId: string; temperatureC: number; heating?: { targetC: number; operation?: string } }>; houseStatuses: unknown };
    expect(telemetry.rooms.find((room) => room.roomId === "room-kitchen")).toMatchObject({ temperatureC: 20.4, heating: { targetC: 18, operation: "heating" } });
    expect(telemetry.houseStatuses).toMatchObject({ intercom: { state: "ringing" } });
    expect((await fetch(`${url}/api/projects/${projectId}/telemetry`)).status).toBe(403);
    expect((await post("/api/bridge/raw", { events: valueEvents([[2, 19]]) })).status).toBe(200);
    const updated = await (await fetch(`${url}/api/projects/${projectId}/telemetry`, { headers: owner })).json() as typeof telemetry;
    expect(updated.rooms.find((room) => room.roomId === "room-kitchen")?.heating?.targetC).toBe(19);
    expect((await post("/api/bridge/inventory", { inventory: structureToInventory(structure, true) })).status).toBe(200);
    const reconnecting = await (await fetch(`${url}/api/projects/${projectId}/telemetry`, { headers: owner })).json() as typeof telemetry;
    expect(reconnecting.houseStatuses).toMatchObject({ intercom: { state: null } });
    expect((await post("/api/bridge/raw", { structure })).status).toBe(200);
    const cleared = await (await fetch(`${url}/api/projects/${projectId}/telemetry`, { headers: owner })).json() as typeof telemetry;
    expect(cleared.houseStatuses).toMatchObject({ intercom: { state: null } });
  });
  it("exports and re-imports the mapping, skipping entries that do not fit", async () => {
    const exported = await (await fetch(`${url}/api/projects/${projectId}/mapping`, { headers: owner })).json() as Record<string, unknown>;
    expect(exported).toMatchObject({ format: "houseviewer-loxone-mapping", version: 1 });
    const bad = await fetch(`${url}/api/projects/${projectId}/mapping/import`, { method: "POST", headers: owner, body: JSON.stringify({ format: "other" }) });
    expect(bad.status).toBe(400);
    const snap = await (await fetch(`${url}/api/projects/${projectId}/snapshot`, { headers: owner })).json() as { loxone: { rooms: Array<{ id: string }> } };
    const roomId = snap.loxone.rooms[0]!.id;
    const file = {
      ...exported,
      decisions: [{ loxoneRoomId: roomId, kind: "leave-unlinked", houseRoomIds: [], origin: "user", updatedAt: new Date().toISOString() },
        { loxoneRoomId: "gone", kind: "exclude", houseRoomIds: [], origin: "user", updatedAt: new Date().toISOString() }],
      automaticMappings: [],
      telemetrySources: {},
    };
    const imported = await fetch(`${url}/api/projects/${projectId}/mapping/import`, { method: "POST", headers: owner, body: JSON.stringify(file) });
    expect(imported.status).toBe(200);
    expect(await imported.json()).toMatchObject({ imported: { decisions: 1, skipped: [expect.stringContaining("gone")] } });
    const again = await (await fetch(`${url}/api/projects/${projectId}/mapping`, { headers: owner })).json() as { decisions: Array<{ loxoneRoomId: string }> };
    expect(again.decisions.map((entry) => entry.loxoneRoomId)).toEqual([roomId]);
  });

  it("exports all available rooms, controls, candidates and selected mappings for round-trip", async () => {
    const pairing = await fetch(`${url}/api/pairings`, { method: "POST", headers: owner, body: JSON.stringify({ projectId }) });
    const { code } = await pairing.json() as { code: string };
    const paired = await fetch(`${url}/api/bridge/pair`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code }),
    });
    const { token } = await paired.json() as { token: string };
    const inventory = {
      schemaVersion: 1, source: "loxone", inventoryVersion: "mapping-export",
      rooms: [
        { id: "auto-room", name: "Keuken" },
        { id: "ambiguous", name: "Badkamer" },
        { id: "unmatched", name: "Unknown room" },
      ],
      controls: [
        { id: "thermostat", name: "Controller", type: "IRoomControllerV2", roomId: "auto-room", stateIds: {}, capabilities: [], actionIds: {} },
        { id: "unassigned", name: "Garden", type: "Switch", stateIds: {}, capabilities: ["switch"], actionIds: {} },
        { id: "unknown", name: "Other", type: "Unsupported", roomId: "unmatched", stateIds: {}, capabilities: [], actionIds: {} },
      ],
    };
    const inventoryResponse = await fetch(`${url}/api/bridge/inventory`, {
      method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ inventory }),
    });
    expect(inventoryResponse.status).toBe(200);
    expect((await fetch(`${url}/api/projects/${projectId}/mapping/import`, {
      method: "POST", headers: owner,
      body: JSON.stringify({ format: "houseviewer-loxone-mapping", version: 1, decisions: [], telemetrySources: {} }),
    })).status).toBe(200);
    const exportedResponse = await fetch(`${url}/api/projects/${projectId}/mapping`, { headers: owner });
    const exported = await exportedResponse.json() as {
      inventory: { houseviewer: { rooms: Array<{ id: string }> }; loxone: typeof inventory };
      matching: { automatic: Array<{ loxoneRoomId: string }>; unmatchedHouseRooms: string[]; unmatchedLoxoneRooms: string[]; review: unknown[] };
      telemetryOptions: Record<string, string[]>;
      automaticMappings: Array<{ loxoneRoomId: string }>;
      decisions: unknown[];
      telemetrySources: Record<string, string>;
    };
    expect(exported.inventory.houseviewer.rooms.map((room) => room.id)).toContain("room-kitchen");
    expect(exported.inventory.houseviewer.rooms.some((room) => exported.matching.unmatchedHouseRooms.includes(room.id))).toBe(true);
    expect(exported.inventory.loxone).toEqual(inventory);
    expect(exported.matching.automatic).toContainEqual(expect.objectContaining({ loxoneRoomId: "auto-room" }));
    expect(exported.matching.review).toContainEqual(expect.objectContaining({
      loxoneRoomId: "ambiguous",
      candidates: expect.arrayContaining([
        expect.objectContaining({ houseRoomId: "room-bath-ground" }),
        expect.objectContaining({ houseRoomId: "room-bath-first" }),
      ]),
    }));
    expect(exported.matching.unmatchedLoxoneRooms).toContain("unmatched");
    expect(exported.telemetryOptions["climate:room-kitchen"]).toContain("thermostat");
    expect(exported.telemetryOptions.irrigation).toContain("unassigned");
    expect(exported.telemetryOptions.alarm).toEqual([]);
    expect(JSON.stringify(exported)).not.toContain(token);
    expect((await fetch(`${url}/api/projects/${projectId}/mapping`)).status).toBe(403);

    exported.telemetrySources.irrigation = "unassigned";
    const imported = await fetch(`${url}/api/projects/${projectId}/mapping/import`, {
      method: "POST", headers: owner, body: JSON.stringify(exported),
    });
    expect(imported.status).toBe(200);
    expect(await imported.json()).toMatchObject({
      matching: { automatic: expect.arrayContaining([expect.objectContaining({ loxoneRoomId: "auto-room" })]) },
      imported: { automaticMappings: 1, telemetrySources: 1, skipped: [] },
    });
  });
});
