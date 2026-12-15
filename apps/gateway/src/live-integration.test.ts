import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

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
});
