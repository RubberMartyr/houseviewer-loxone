import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { randomBytes, createHash } from "node:crypto";
import type {
  HouseInventory,
  LoxoneInventory,
  MappingDecision,
} from "@houseviewer/contracts";
import type { AutomaticMapping } from "@houseviewer/matching";

export type Pairing = { code: string; projectId: string; expiresAt: string };
export type Installation = {
  id: string;
  projectId: string;
  tokenHash: string;
  revokedAt?: string;
  lastSeenAt?: string;
};
export type DemoCommand = {
  requestId: string;
  projectId: string;
  controlId: string;
  desiredState: boolean;
  expiresAt: string;
  status: "pending" | "confirmed" | "unknown";
  createdAt: string;
};

export type GatewayState = {
  schemaVersion: 1;
  projectId: string;
  currentRevision: "current" | "changed";
  architecturalHouse: unknown;
  house: HouseInventory;
  loxone: LoxoneInventory;
  decisions: MappingDecision[];
  automaticMappings: AutomaticMapping[];
  version: number;
  pairings: Pairing[];
  installations: Installation[];
  states: Record<string, { value: boolean | number; updatedAt: string }>;
  commands: DemoCommand[];
  sourceMode?: "simulator" | "miniserver";
  rawStructure?: unknown;
  rawStates?: Record<string, { event: unknown; updatedAt: string }>;
  telemetrySources?: Record<string, string>;
  lightExclusions?: string[];
};

export type GatewayStore = {
  state: GatewayState;
  save(): Promise<void>;
  saveSoon(): void;
};

export function hashBridgeToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function newBridgeCredentials(): { token: string; tokenHash: string } {
  const token = randomBytes(32).toString("base64url");
  return { token, tokenHash: hashBridgeToken(token) };
}

export async function createStore(
  filePath: string,
  initial: Omit<GatewayState, "schemaVersion" | "version" | "pairings" | "installations" | "states" | "commands" | "decisions" | "automaticMappings">,
  legacyChangedHouse: unknown = initial.architecturalHouse,
): Promise<GatewayStore> {
  await mkdir(dirname(filePath), { recursive: true });
  let state: GatewayState;
  try {
    const saved = JSON.parse(await readFile(filePath, "utf8")) as GatewayState;
    if (saved.schemaVersion !== 1 || saved.projectId !== initial.projectId) {
      throw new Error("Unsupported or mismatched gateway persistence file.");
    }
    state = {
      ...saved,
      architecturalHouse: saved.architecturalHouse ?? (
        saved.currentRevision === "changed" ? legacyChangedHouse : initial.architecturalHouse
      ),
      automaticMappings: saved.automaticMappings ?? [],
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    state = {
      schemaVersion: 1,
      ...initial,
      decisions: [],
      automaticMappings: [],
      version: 1,
      pairings: [],
      installations: [],
      states: {},
      commands: [],
    };
  }

  let saveChain = Promise.resolve();
  let pending: NodeJS.Timeout | undefined;
  const write = async (): Promise<void> => {
    const snapshot = JSON.stringify(state, null, 2);
    saveChain = saveChain.then(async () => {
      const temporaryPath = `${filePath}.tmp`;
      await writeFile(temporaryPath, snapshot, { mode: 0o600 });
      await rename(temporaryPath, filePath);
    });
    await saveChain;
  };
  return {
    state,
    async save() {
      if (pending) clearTimeout(pending);
      pending = undefined;
      await write();
    },
    // High-frequency live data must not block requests (heartbeats) on slow storage.
    saveSoon() {
      if (pending) return;
      pending = setTimeout(() => {
        pending = undefined;
        void write().catch((error: unknown) => console.error("Deferred state save failed:", error));
      }, 5000);
      pending.unref();
    },
  };
}
