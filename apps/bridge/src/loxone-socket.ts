import { parseEventTable, type LoxoneEvent } from "./loxone-events.js";

type Pending = {
  resolve: (value: string) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
};

/** One command at a time: Loxone responses do not carry request identifiers. */
export class LoxoneSocket {
  private socket: WebSocket | undefined;
  private header: { type: number; length: number } | undefined;
  private pending: Pending | undefined;
  private keepalive: NodeJS.Timeout | undefined;
  private lastPong = Date.now();
  private messageChain = Promise.resolve();

  constructor(
    private readonly url: string,
    private readonly onEvents: (events: LoxoneEvent[]) => void,
    private readonly onClose: (reason: string) => void,
  ) {}

  async open(): Promise<void> {
    if (this.socket) throw new Error("Miniserver socket already opened.");
    const socket = new WebSocket(this.url, "remotecontrol");
    socket.binaryType = "arraybuffer";
    this.socket = socket;
    socket.addEventListener("message", (event) => {
      this.messageChain = this.messageChain.then(() => this.receive(event.data)).catch((error: unknown) => {
        this.fail(`Invalid Miniserver WebSocket message (${error instanceof Error ? error.message : "unknown"}).`);
      });
    });
    socket.addEventListener("close", () => this.fail("Miniserver disconnected."));
    socket.addEventListener("error", () => this.fail("Miniserver WebSocket error."));
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        socket.close();
        reject(new Error("Miniserver connection timed out."));
      }, 10_000);
      socket.addEventListener("open", () => {
        clearTimeout(timer);
        resolve();
      }, { once: true });
      socket.addEventListener("close", () => {
        clearTimeout(timer);
        reject(new Error("Miniserver connection could not be opened."));
      }, { once: true });
    });
    this.lastPong = Date.now();
    this.keepalive = setInterval(() => {
      if (Date.now() - this.lastPong > 45_000) {
        this.fail("Miniserver keepalive timed out.");
        return;
      }
      if (socket.readyState === WebSocket.OPEN) socket.send("keepalive");
    }, 15_000);
  }

  async request(command: string): Promise<string> {
    const socket = this.socket;
    if (!socket || socket.readyState !== WebSocket.OPEN) throw new Error("Miniserver is not connected.");
    if (this.pending) throw new Error("A Miniserver request is already in progress.");
    return new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => this.fail("Miniserver request timed out."), 30_000);
      this.pending = { resolve, reject, timer };
      try {
        socket.send(command);
      } catch {
        this.fail("Could not send Miniserver request.");
      }
    });
  }

  close(reason = "Miniserver connection closed."): void {
    this.fail(reason);
  }

  private fail(reason: string): void {
    const socket = this.socket;
    if (!socket) return;
    this.socket = undefined;
    if (this.keepalive) clearInterval(this.keepalive);
    this.keepalive = undefined;
    if (this.pending) {
      clearTimeout(this.pending.timer);
      this.pending.reject(new Error(reason));
      this.pending = undefined;
    }
    if (socket.readyState < WebSocket.CLOSING) socket.close();
    this.onClose(reason);
  }

  private async receive(data: unknown): Promise<void> {
    const bytes = data instanceof ArrayBuffer ? Buffer.from(data)
      : data instanceof Blob ? Buffer.from(await data.arrayBuffer())
        : undefined;
    if (!this.header) {
      if (!bytes || bytes.length !== 8 || bytes[0] !== 3) throw new Error(`Invalid header (${bytes ? `${bytes.length} bytes, first ${bytes[0]}` : "text"}).`);
      const type = bytes[1]!;
      if (bytes[2]! & 1) return;
      const length = bytes.readUInt32LE(4);
      if (type === 6) {
        this.lastPong = Date.now();
        return;
      }
      if (type === 5) throw new Error("Miniserver out of service.");
      if (length > 32_000_000) throw new Error("Miniserver message too large.");
      this.header = { type, length };
      return;
    }
    const header = this.header;
    this.header = undefined;
    // The Miniserver may send a preliminary header before the exact one; the exact header replaces it.
    if (bytes && typeof data !== "string" && bytes.length === 8 && bytes[0] === 3 && header.length !== 8) {
      const length = bytes.readUInt32LE(4);
      if (bytes[2]! & 1) {
        this.header = header;
        return;
      }
      if (length > 32_000_000) throw new Error("Miniserver message too large.");
      this.header = { type: bytes[1]!, length };
      return;
    }
    const payload = typeof data === "string" ? Buffer.from(data, "utf8") : bytes;
    if (!payload || payload.length !== header.length) throw new Error(`Invalid payload length (type ${header.type}, expected ${header.length}, got ${payload?.length ?? "none"}).`);
    if ([2, 3, 4, 7].includes(header.type)) {
      this.onEvents(parseEventTable(header.type, payload));
      return;
    }
    // Type 1 is a file response, as used for data/LoxAPP3.json.
    if (![0, 1].includes(header.type) || !this.pending) throw new Error(`Unexpected Miniserver response (type ${header.type}).`);
    const pending = this.pending;
    this.pending = undefined;
    clearTimeout(pending.timer);
    pending.resolve(new TextDecoder("utf-8", { fatal: true }).decode(payload));
  }
}
