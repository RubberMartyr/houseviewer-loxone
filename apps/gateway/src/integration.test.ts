import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { readFileSync } from "node:fs";
import { structureToInventory } from "../../bridge/src/loxone.js";
import { createStore } from "./store.js";

const projectId = "fixture-house";
const ownerHeaders = {
  "content-type": "application/json",
  "x-demo-project": projectId,
  "x-demo-role": "owner",
};
let baseUrl = "";
let tempDir = "";
let runtime: typeof import("./server.js");
let bridgeToken = "";

describe("gateway integration entry points", () => {
  beforeAll(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "houseviewer-gateway-test-"));
    process.env.DATA_DIR = tempDir;
    process.env.GATEWAY_PORT = "0";
    process.env.DEMO_AUTH = "true";
    process.env.DEMO_PROJECT_ID = projectId;
    runtime = await import("./server.js");
    await new Promise<void>((resolveReady) => {
      if (runtime.server.listening) return resolveReady();
      runtime.server.once("listening", resolveReady);
    });
    const address = runtime.server.address();
    if (!address || typeof address === "string") throw new Error("Gateway did not bind a TCP port.");
    baseUrl = `http://127.0.0.1:${address.port}`;

    const pair = await fetch(`${baseUrl}/api/pairings`, {
      method: "POST",
      headers: ownerHeaders,
      body: JSON.stringify({ projectId }),
    });
    expect(pair.status).toBe(201);
    const pairing = await pair.json() as { code: string };
    const bridgeResponse = await fetch(`${baseUrl}/api/bridge/pair`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code: pairing.code }),
    });
    expect(bridgeResponse.status).toBe(200);
    const installation = await bridgeResponse.json() as { token: string };
    bridgeToken = installation.token;
    const replayPair = await fetch(`${baseUrl}/api/bridge/pair`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code: pairing.code }),
    });
    expect(replayPair.status).toBe(404);
    const fixture = JSON.parse(readFileSync(resolve(process.cwd(), "fixtures/loxone-structure.json"), "utf8")) as unknown;
    const inventory = structureToInventory(fixture);
    await fetch(`${baseUrl}/api/bridge/inventory`, {
      method: "POST",
      headers: { authorization: `Bearer ${bridgeToken}`, "content-type": "application/json" },
      body: JSON.stringify({ inventory }),
    });
  });

  afterAll(async () => {
    if (runtime?.server.listening) await new Promise<void>((resolveClose, reject) => {
      runtime.server.close((error) => error ? reject(error) : resolveClose());
    });
    if (tempDir) await rm(tempDir, { recursive: true, force: true });
  });

  it("pairs once, scopes household reads to the project, and rejects unauthenticated or foreign access", async () => {
    const snapshot = await fetch(`${baseUrl}/api/projects/${projectId}/snapshot`, { headers: ownerHeaders });
    expect(snapshot.status).toBe(200);
    expect((await snapshot.json() as { loxone: { rooms: unknown[] } }).loxone.rooms.length).toBe(7);

    const anonymous = await fetch(`${baseUrl}/api/projects/${projectId}/snapshot`);
    const foreign = await fetch(`${baseUrl}/api/projects/another-house/snapshot`, { headers: ownerHeaders });
    expect(anonymous.status).toBe(403);
    expect(foreign.status).toBe(403);
    const anonymousCommand = await fetch(`${baseUrl}/api/projects/${projectId}/commands`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(anonymousCommand.status).toBe(403);
    const foreignCommand = await fetch(`${baseUrl}/api/projects/another-house/commands`, {
      method: "POST",
      headers: ownerHeaders,
      body: JSON.stringify({}),
    });
    expect(foreignCommand.status).toBe(403);
  });

  it("persists room decisions and enforces versions, expiry, and revocation", async () => {
    const response = await fetch(`${baseUrl}/api/projects/${projectId}/snapshot`, { headers: ownerHeaders });
    const current = await response.json() as { version: number };
    const decision = {
      loxoneRoomId: "00000001-0000-0000-0000-000000000001",
      kind: "link",
      houseRoomIds: ["room-kitchen"],
      origin: "user",
      updatedAt: new Date().toISOString(),
    };
    const saved = await fetch(`${baseUrl}/api/projects/${projectId}/decisions`, {
      method: "POST",
      headers: ownerHeaders,
      body: JSON.stringify({ expectedVersion: current.version, decision }),
    });
    expect(saved.status).toBe(200);
    const savedSnapshot = await saved.json() as { version: number };
    const stale = await fetch(`${baseUrl}/api/projects/${projectId}/decisions`, {
      method: "POST",
      headers: ownerHeaders,
      body: JSON.stringify({ expectedVersion: current.version, decision }),
    });
    expect(stale.status).toBe(409);

    const livingDecision = {
      loxoneRoomId: "00000001-0000-0000-0000-000000000002",
      kind: "link",
      houseRoomIds: ["room-living"],
      origin: "user",
      updatedAt: new Date().toISOString(),
    };
    const savedLiving = await fetch(`${baseUrl}/api/projects/${projectId}/decisions`, {
      method: "POST",
      headers: ownerHeaders,
      body: JSON.stringify({ expectedVersion: savedSnapshot.version, decision: livingDecision }),
    });
    const livingSnapshot = await savedLiving.json() as { version: number };
    const reload = JSON.parse(await readFile(join(tempDir, "gateway-state.json"), "utf8")) as { decisions: Array<{ loxoneRoomId: string; revisionLastVerified?: string }> };
    expect(reload.decisions[0]?.loxoneRoomId).toBe(decision.loxoneRoomId);
    expect(reload.decisions[0]?.revisionLastVerified).toBe("fixture-revision-1");

    const splitRevision = await fetch(`${baseUrl}/api/projects/${projectId}/house/revision`, {
      method: "POST",
      headers: ownerHeaders,
      body: JSON.stringify({ expectedVersion: livingSnapshot.version, revision: "changed" }),
    });
    expect(splitRevision.status).toBe(200);
    const splitSnapshot = await splitRevision.json() as {
      matching: { confirmed: Array<{ loxoneRoomId: string }>; review: Array<{ loxoneRoomId: string; reason: string }> };
      version: number;
    };
    expect(splitSnapshot.matching.confirmed.map((entry) => entry.loxoneRoomId)).toContain(decision.loxoneRoomId);
    expect(splitSnapshot.matching.review).toContainEqual(expect.objectContaining({
      loxoneRoomId: livingDecision.loxoneRoomId,
      reason: expect.stringContaining("previously linked"),
    }));
    const reopened = await createStore(join(tempDir, "gateway-state.json"), {
      projectId,
      currentRevision: "current",
      architecturalHouse: runtime.store.state.architecturalHouse,
      house: runtime.store.state.house,
      loxone: runtime.store.state.loxone,
    });
    expect(reopened.state.decisions.find((entry) => entry.loxoneRoomId === decision.loxoneRoomId)?.revisionLastVerified)
      .toBe("fixture-revision-2");

    const expired = await fetch(`${baseUrl}/api/projects/${projectId}/commands`, {
      method: "POST",
      headers: ownerHeaders,
      body: JSON.stringify({
        requestId: "expired-command",
        controlId: "10000001-0000-0000-0000-000000000003",
        desiredState: true,
        expiresAt: new Date(Date.now() - 1).toISOString(),
      }),
    });
    expect(expired.status).toBe(400);

    const shortCommand = await fetch(`${baseUrl}/api/projects/${projectId}/commands`, {
      method: "POST",
      headers: ownerHeaders,
      body: JSON.stringify({
        requestId: "short-lived-command",
        controlId: "10000001-0000-0000-0000-000000000003",
        desiredState: true,
        expiresAt: new Date(Date.now() + 150).toISOString(),
      }),
    });
    expect(shortCommand.status).toBe(202);
    await new Promise((resolveWait) => setTimeout(resolveWait, 200));
    const afterExpiry = await fetch(`${baseUrl}/api/bridge/commands`, {
      headers: { authorization: `Bearer ${bridgeToken}` },
    });
    expect((await afterExpiry.json() as { commands: unknown[] }).commands).toHaveLength(0);
    const reconnect = await fetch(`${baseUrl}/api/bridge/heartbeat`, {
      method: "POST",
      headers: { authorization: `Bearer ${bridgeToken}` },
    });
    expect(reconnect.status).toBe(200);
    const afterReconnect = await fetch(`${baseUrl}/api/bridge/commands`, {
      headers: { authorization: `Bearer ${bridgeToken}` },
    });
    expect((await afterReconnect.json() as { commands: unknown[] }).commands).toHaveLength(0);

    const revoke = await fetch(`${baseUrl}/api/projects/${projectId}/installations/revoke`, {
      method: "POST",
      headers: ownerHeaders,
      body: "{}",
    });
    expect(revoke.status).toBe(200);
    const disconnected = await fetch(`${baseUrl}/api/bridge/heartbeat`, {
      method: "POST",
      headers: { authorization: `Bearer ${bridgeToken}` },
    });
    expect(disconnected.status).toBe(401);
    const revokedState = await fetch(`${baseUrl}/api/bridge/commands`, {
      headers: { authorization: `Bearer ${bridgeToken}` },
    });
    expect(revokedState.status).toBe(401);
  });

  it("validates uploaded house JSON, updates the inventory, and backs up the previous model", async () => {
    const currentResponse = await fetch(`${baseUrl}/api/projects/${projectId}/house`, { headers: ownerHeaders });
    expect(currentResponse.status).toBe(200);
    const current = await currentResponse.json() as { architecturalHouse: unknown };
    const snapshotResponse = await fetch(`${baseUrl}/api/projects/${projectId}/snapshot`, { headers: ownerHeaders });
    const snapshot = await snapshotResponse.json() as { version: number };

    const invalid = await fetch(`${baseUrl}/api/projects/${projectId}/house`, {
      method: "POST",
      headers: ownerHeaders,
      body: JSON.stringify({ expectedVersion: snapshot.version, architecturalHouse: { levels: [], rooms: [] } }),
    });
    expect(invalid.status).toBe(400);

    const replacement = JSON.parse(readFileSync(resolve(process.cwd(), "fixtures/house.json"), "utf8")) as unknown;
    const duplicateRoomIds = JSON.parse(JSON.stringify(replacement)) as { rooms: Array<{ id: string }> };
    duplicateRoomIds.rooms[1]!.id = duplicateRoomIds.rooms[0]!.id;
    const duplicate = await fetch(`${baseUrl}/api/projects/${projectId}/house`, {
      method: "POST",
      headers: ownerHeaders,
      body: JSON.stringify({ expectedVersion: snapshot.version, architecturalHouse: duplicateRoomIds }),
    });
    expect(duplicate.status).toBe(400);

    const updated = await fetch(`${baseUrl}/api/projects/${projectId}/house`, {
      method: "POST",
      headers: ownerHeaders,
      body: JSON.stringify({ expectedVersion: snapshot.version, architecturalHouse: replacement }),
    });
    expect(updated.status).toBe(200);
    expect((await updated.json() as { house: { revisionId: string } }).house.revisionId).toMatch(/^uploaded-/u);

    const backup = JSON.parse(await readFile(join(tempDir, "architectural-house.json.bak"), "utf8")) as unknown;
    expect(backup).toEqual(current.architecturalHouse);
    const updatedHouse = await fetch(`${baseUrl}/api/projects/${projectId}/house`, { headers: ownerHeaders });
    expect((await updatedHouse.json() as { architecturalHouse: unknown }).architecturalHouse).toEqual(replacement);
  });

  it("accepts a footprint-only model and preserves missing room decisions for review", async () => {
    const snapshotResponse = await fetch(`${baseUrl}/api/projects/${projectId}/snapshot`, { headers: ownerHeaders });
    const initial = await snapshotResponse.json() as { version: number };
    const decision = {
      loxoneRoomId: "00000001-0000-0000-0000-000000000001",
      kind: "link",
      houseRoomIds: ["room-kitchen"],
      origin: "user",
      updatedAt: new Date().toISOString(),
    };
    const decisionResponse = await fetch(`${baseUrl}/api/projects/${projectId}/decisions`, {
      method: "POST",
      headers: ownerHeaders,
      body: JSON.stringify({ expectedVersion: initial.version, decision }),
    });
    expect(decisionResponse.status).toBe(200);
    const saved = await decisionResponse.json() as { version: number };
    const footprint = {
      levels: [{
        id: "ground",
        elevation: 0,
        height: 2.8,
        footprint: { outer: [{ x: 0, z: 0 }, { x: 5, z: 0 }, { x: 0, z: 5 }] },
      }],
      rooms: [],
    };
    const upload = (house: unknown, version: number) => fetch(`${baseUrl}/api/projects/${projectId}/house`, {
      method: "POST",
      headers: ownerHeaders,
      body: JSON.stringify({ expectedVersion: version, architecturalHouse: house }),
    });
    const invalid = await upload({
      levels: [{ id: "ground", footprint: { outer: [{ x: 0, z: "invalid" }] } }],
      rooms: [],
    }, saved.version);
    expect(invalid.status).toBe(400);

    const response = await upload(footprint, saved.version);
    expect(response.status).toBe(200);
    const updated = await response.json() as {
      version: number;
      house: { rooms: unknown[] };
      decisions: Array<{ loxoneRoomId: string }>;
      matching: { confirmed: unknown[]; review: Array<{ loxoneRoomId: string; reason: string }> };
    };
    expect(updated.house.rooms).toEqual([]);
    expect(updated.decisions).toContainEqual(expect.objectContaining({ loxoneRoomId: decision.loxoneRoomId }));
    expect(updated.matching.confirmed).toHaveLength(0);
    expect(updated.matching.review).toContainEqual(expect.objectContaining({
      loxoneRoomId: decision.loxoneRoomId,
      reason: expect.stringContaining("previously linked"),
    }));
    const persisted = await fetch(`${baseUrl}/api/projects/${projectId}/house`, { headers: ownerHeaders });
    expect((await persisted.json() as { architecturalHouse: unknown }).architecturalHouse).toEqual(footprint);

    const previousModel = JSON.parse(await readFile(join(tempDir, "architectural-house.json.bak"), "utf8")) as unknown;
    const restored = await upload(previousModel, updated.version);
    expect(restored.status).toBe(200);
    expect((await restored.json() as { matching: { confirmed: Array<{ loxoneRoomId: string }> } }).matching.confirmed)
      .toContainEqual(expect.objectContaining({ loxoneRoomId: decision.loxoneRoomId }));
  });

  it("restores the changed fixture model when upgrading an older saved state", async () => {
    const oldState = JSON.parse(await readFile(join(tempDir, "gateway-state.json"), "utf8")) as Record<string, unknown>;
    delete oldState.architecturalHouse;
    oldState.currentRevision = "changed";
    const legacyPath = join(tempDir, "legacy-state.json");
    await writeFile(legacyPath, JSON.stringify(oldState));
    const changed = JSON.parse(readFileSync(resolve(process.cwd(), "fixtures/house-revised.json"), "utf8")) as unknown;
    const initial = {
      projectId,
      currentRevision: "current" as const,
      architecturalHouse: {},
      house: runtime.store.state.house,
      loxone: runtime.store.state.loxone,
    };
    const migrated = await createStore(legacyPath, initial, changed);
    expect(migrated.state.architecturalHouse).toEqual(changed);
  });
});
