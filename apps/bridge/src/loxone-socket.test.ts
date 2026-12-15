import { afterEach, describe, expect, it, vi } from "vitest";
import { LoxoneSocket } from "./loxone-socket.js";

class FakeSocket extends EventTarget {
  static OPEN = 1;
  static CLOSING = 2;
  static latest: FakeSocket;
  readyState = 0;
  binaryType = "";
  sent: string[] = [];

  constructor(_url: string, _protocol: string) {
    super();
    FakeSocket.latest = this;
    queueMicrotask(() => {
      this.readyState = 1;
      this.dispatchEvent(new Event("open"));
    });
  }
  send(value: string) { this.sent.push(value); }
  close() {
    this.readyState = 3;
    this.dispatchEvent(new Event("close"));
  }
  message(data: string | ArrayBuffer) { this.dispatchEvent(new MessageEvent("message", { data })); }
}

function frame(type: number, payload: Buffer): [ArrayBuffer, ArrayBuffer] {
  const header = Buffer.alloc(8);
  header[0] = 3;
  header[1] = type;
  header.writeUInt32LE(payload.length, 4);
  return [Uint8Array.from(header).buffer, Uint8Array.from(payload).buffer];
}

afterEach(() => vi.unstubAllGlobals());

describe("Loxone WebSocket framing", () => {
  it("delivers state events interleaved with a command response", async () => {
    vi.stubGlobal("WebSocket", FakeSocket);
    const events = vi.fn();
    const closed = vi.fn();
    const socket = new LoxoneSocket("ws://127.0.0.1/ws/rfc6455", events, closed);
    await socket.open();
    const response = socket.request("data/LoxAPP3.json");
    const value = Buffer.alloc(24);
    value.writeDoubleLE(22.5, 16);
    for (const packet of frame(2, value)) FakeSocket.latest.message(packet);
    for (const packet of frame(0, Buffer.from('{"rooms":{}}'))) FakeSocket.latest.message(packet);
    await expect(response).resolves.toBe('{"rooms":{}}');
    expect(events).toHaveBeenCalledWith([{ type: "value", id: "00000000-0000-0000-0000000000000000", value: 22.5 }]);
    socket.close();
    expect(closed).toHaveBeenCalledOnce();
  });

  it("accepts an exact header that follows a preliminary file header", async () => {
    vi.stubGlobal("WebSocket", FakeSocket);
    const socket = new LoxoneSocket("ws://127.0.0.1/ws/rfc6455", () => {}, () => {});
    await socket.open();
    const response = socket.request("data/LoxAPP3.json");
    const body = Buffer.from('{"rooms":{}}');
    const [preliminary] = frame(1, Buffer.alloc(body.length + 5));
    const [exact, payload] = frame(1, body);
    for (const packet of [preliminary, exact, payload]) FakeSocket.latest.message(packet);
    await expect(response).resolves.toBe('{"rooms":{}}');
    socket.close();
  });

  it("rejects an outstanding request on malformed framing", async () => {
    vi.stubGlobal("WebSocket", FakeSocket);
    const socket = new LoxoneSocket("ws://127.0.0.1/ws/rfc6455", () => {}, () => {});
    await socket.open();
    const result = socket.request("request");
    FakeSocket.latest.message(Uint8Array.from([1, 2, 3]).buffer);
    await expect(result).rejects.toThrow("Invalid Miniserver WebSocket message");
  });
});
