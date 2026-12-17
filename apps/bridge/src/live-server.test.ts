import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => ({ online: false, rejectSaved: false, denyLogin: false, serials: [] as string[], tokens: [] as (string | undefined)[], posts: [] as string[] }));
vi.mock("./loxberry.js", () => ({
  readLoxberryMiniserver: async () => ({ name: "test", host: "localhost", port: 80, httpsPort: 443, preferHttps: false, username: "test", password: "test" }),
}));
vi.mock("./loxone-client.js", () => {
  class SavedTokenRejectedError extends Error {}
  return {
  SavedTokenRejectedError,
  LoxoneReadClient: class {
    constructor(_config: unknown, serial: string, _events: unknown, _close: unknown,
      private token: string | undefined, private save: (token: string, expiry: number) => Promise<void>) {
      fake.serials.push(serial);
      fake.tokens.push(token);
    }
    async connect() {
      if (!fake.online) throw new Error("Miniserver offline");
      if (this.token && fake.rejectSaved) {
        fake.rejectSaved = false;
        throw new SavedTokenRejectedError("saved token rejected");
      }
      if (!this.token && fake.denyLogin) throw new Error("Miniserver request failed (401).");
      if (!this.token) await this.save("renewed-loxone-token", Date.now() + 86400_000);
      return { rooms: {}, controls: {} };
    }
    close() {}
  },
}; });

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
      number: 1, serial: "0123456789AB", token: "saved-token", projectId: "fixture-house", loxoneToken: "legacy-token",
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
    fake.rejectSaved = true;
    fake.online = true;
    await vi.waitFor(async () => expect((await health()).connected).toBe(true), { timeout: 7000 });
    expect(fake.serials).toEqual(["0123456789AB", "0123456789AB", "0123456789AB"]);
    expect(fake.tokens).toEqual(["legacy-token", "legacy-token", undefined]);
    const saved = JSON.parse(await readFile(join(directory, "miniserver-bridge.json"), "utf8")) as Record<string, unknown>;
    expect(saved).toMatchObject({ loxoneToken: "renewed-loxone-token", loxoneTokenValidUntil: expect.any(Number), projectId: "fixture-house" });
    expect((await stat(join(directory, "miniserver-bridge.json"))).mode & 0o777).toBe(0o600);
    expect(fake.posts.some((path) => path.endsWith("/api/bridge/inventory"))).toBe(true);
    expect(fake.posts.some((path) => path.endsWith("/api/bridge/raw"))).toBe(true);
    expect(fake.posts.some((path) => path.endsWith("/api/bridge/pair"))).toBe(false);
  });

  it("re-authenticates with credentials directly when the saved expiry has passed", async () => {
    await new Promise<void>((done) => server.close(() => done()));
    vi.resetModules();
    fake.tokens.length = 0;
    await writeFile(join(directory, "miniserver-bridge.json"), JSON.stringify({
      number: 1, serial: "0123456789AB", token: "saved-token", projectId: "fixture-house",
      loxoneToken: "expired-token", loxoneTokenValidUntil: Date.now() - 1000,
    }));
    ({ server } = await import("./live-server.js"));
    await vi.waitFor(async () => {
      const saved = JSON.parse(await readFile(join(directory, "miniserver-bridge.json"), "utf8")) as Record<string, unknown>;
      expect(saved.loxoneToken).toBe("renewed-loxone-token");
    });
    expect(fake.tokens).toEqual([undefined]);
  });

  it("does not repeatedly attempt rejected credentials", async () => {
    await new Promise<void>((done) => server.close(() => done()));
    vi.resetModules();
    fake.tokens.length = 0;
    fake.denyLogin = true;
    await writeFile(join(directory, "miniserver-bridge.json"), JSON.stringify({
      number: 1, serial: "0123456789AB", token: "saved-token", projectId: "fixture-house",
      loxoneToken: "expired-token", loxoneTokenValidUntil: Date.now() - 1000,
    }));
    ({ server } = await import("./live-server.js"));
    await vi.waitFor(() => expect(fake.tokens).toHaveLength(1));
    await new Promise((done) => setTimeout(done, 1500));
    expect(fake.tokens).toEqual([undefined]);
  });
});
