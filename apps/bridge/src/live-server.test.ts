import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => ({ online: false, serials: [] as string[], posts: [] as string[] }));
vi.mock("./loxberry.js", () => ({
  readLoxberryMiniserver: async () => ({ name: "test", host: "localhost", port: 80, httpsPort: 443, preferHttps: false, username: "test", password: "test" }),
}));
vi.mock("./loxone-client.js", () => ({
  LoxoneReadClient: class {
    constructor(_config: unknown, serial: string) { fake.serials.push(serial); }
    async connect() {
      if (!fake.online) throw new Error("Miniserver offline");
      return { rooms: {}, controls: {} };
    }
    close() {}
  },
}));

describe("saved bridge reconnect", () => {
  let directory = "";
  let server: typeof import("./live-server.js").server;
  afterAll(async () => {
    if (server?.listening) await new Promise<void>((done) => server.close(() => done()));
    vi.unstubAllGlobals();
    delete process.env.DATA_DIR;
    delete process.env.BRIDGE_PORT;
    if (directory) await rm(directory, { recursive: true, force: true });
  });

  it("loads saved settings, reports reconnecting offline, then publishes without pairing", async () => {
    directory = await mkdtemp(join(tmpdir(), "houseviewer-reconnect-"));
    await writeFile(join(directory, "miniserver-bridge.json"), JSON.stringify({
      number: 1, serial: "0123456789AB", token: "saved-token", projectId: "fixture-house",
    }));
    process.env.DATA_DIR = directory;
    process.env.BRIDGE_PORT = "0";
    const realFetch = globalThis.fetch;
    vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input).startsWith("http://127.0.0.1:5180/")) {
        expect(new Headers(init?.headers).get("authorization")).toBe("Bearer saved-token");
        fake.posts.push(String(input));
        return new Response("{}", { status: 200 });
      }
      return realFetch(input, init);
    });
    ({ server } = await import("./live-server.js"));
    await new Promise<void>((done) => server.listening ? done() : server.once("listening", done));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Bridge failed to listen.");
    const health = async () => (await realFetch(`http://127.0.0.1:${address.port}/health`)).json() as Promise<{ status: string; connected: boolean; configured: boolean }>;
    await vi.waitFor(async () => expect((await health()).status).toContain("Reconnecting"));
    expect(await health()).toMatchObject({ configured: true, connected: false });
    fake.online = true;
    await vi.waitFor(async () => expect((await health()).connected).toBe(true), { timeout: 5000 });
    expect(fake.serials).toEqual(["0123456789AB", "0123456789AB"]);
    expect(fake.posts.some((path) => path.endsWith("/api/bridge/inventory"))).toBe(true);
    expect(fake.posts.some((path) => path.endsWith("/api/bridge/raw"))).toBe(true);
    expect(fake.posts.some((path) => path.endsWith("/api/bridge/pair"))).toBe(false);
  });
});
