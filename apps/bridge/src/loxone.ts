import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { LoxoneInventorySchema, type LoxoneInventory } from "@houseviewer/contracts";

type JsonRecord = Record<string, unknown>;

const record = (value: unknown): JsonRecord =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as JsonRecord
    : {};

const text = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() ? value : undefined;

const uuidFrom = (value: unknown): string | undefined => {
  if (typeof value === "string") return text(value);
  return text(record(value).uuid);
};

function stableVersion(input: unknown): string {
  return createHash("sha256").update(JSON.stringify(input)).digest("hex").slice(0, 20);
}

function stateIdentifiers(value: unknown): Record<string, string> {
  const states: Record<string, string> = {};
  for (const [key, state] of Object.entries(record(value))) {
    const id = typeof state === "string" ? state : text(record(state).id);
    if (id) states[key] = id;
  }
  return states;
}

function capabilitiesFor(type: string | undefined): {
  capabilities: Array<"temperature" | "switch">;
  actionIds: { on?: string; off?: string };
} {
  if (type === "Switch") {
    return { capabilities: ["switch"], actionIds: { on: "On", off: "Off" } };
  }
  return { capabilities: [], actionIds: {} };
}

/**
 * LoxAPP3 inventory adapter. It accepts the documented structure-file shape
 * (rooms and controls keyed by UUID) and retains unknown leaf controls for
 * review. Nested control containers are traversed without emitting duplicate
 * parent rows. Command identifiers are a fixed allow-list, never source URLs.
 */
export function structureToInventory(input: unknown, includeParents = false): LoxoneInventory {
  const structure = record(input);
  const rooms = Object.entries(record(structure.rooms)).map(([key, value]) => {
    const room = record(value);
    const id = text(room.uuid) ?? key;
    const description = text(room.description) ?? text(room.desc);
    return {
      id,
      ...(typeof room.name === "string" ? { name: room.name } : {}),
      ...(description ? { description } : {}),
      ...(typeof room.floorName === "string" ? { floorLabel: room.floorName } : {}),
    };
  });

  const controls: LoxoneInventory["controls"] = [];
  const seen = new Set<string>();
  const visit = (
    controlMap: unknown,
    inheritedRoom?: string,
  ): void => {
    for (const [key, value] of Object.entries(record(controlMap))) {
      const control = record(value);
      const id = text(control.uuid) ?? key;
      if (!id || seen.has(id)) continue;
      const roomId = uuidFrom(control.room) ?? inheritedRoom;
      const children = control.subControls ?? control.children;
      const childEntries = Object.keys(record(children));
      if (childEntries.length > 0 && !includeParents) {
        visit(children, roomId);
        continue;
      }

      seen.add(id);
      const type = text(control.type);
      const details = record(control.details);
      const format = text(details.actualFormat) ?? text(details.format);
      const energyFlow = (type === "EFM" || type === "EnergyFlowMonitor") && Array.isArray(details.nodes)
        ? {
          nodes: details.nodes.map(record).map((node) => ({
            title: text(node.title) ?? "",
            nodeType: text(node.nodeType) ?? "",
            actualEfmState: text(node.actualEfmState),
            ctrlUuid: uuidFrom(node.ctrlUuid),
          })),
          rest: details.rest === true || details.rest === 1,
          restName: text(details.restName),
          storageFormat: text(details.storageFormat),
        } : undefined;
      const actionUuid = uuidFrom(control.uuidAction);
      const capability = capabilitiesFor(type);
      const name = text(control.name);
      controls.push({
        id,
        ...(name ? { name } : {}),
        ...(type ? { type } : {}),
        ...(roomId ? { roomId } : {}),
        ...(format ? { format } : {}),
        ...(energyFlow ? { energyFlow } : {}),
        storageFormat: text(details.storageFormat),
        ...(typeof details.storageMax === "number" && details.storageMax > 0
          ? { storageMax: details.storageMax } : {}),
        ...(actionUuid ? { actionUuid } : {}),
        stateIds: stateIdentifiers(control.states),
        capabilities: capability.capabilities,
        actionIds: capability.actionIds,
      });
      if (childEntries.length > 0) visit(children, roomId);
    }
  };
  visit(structure.controls);

  return LoxoneInventorySchema.parse({
    schemaVersion: 1,
    source: "loxone",
    inventoryVersion: stableVersion(input),
    rooms: rooms.sort((a, b) => a.id.localeCompare(b.id, "en")),
    controls: controls.sort((a, b) => a.id.localeCompare(b.id, "en")),
  });
}

export class StructureFileAdapter {
  constructor(private readonly filePath: string) {}

  async readInventory(): Promise<LoxoneInventory> {
    const raw = JSON.parse(await readFile(this.filePath, "utf8")) as unknown;
    return structureToInventory(raw);
  }
}
