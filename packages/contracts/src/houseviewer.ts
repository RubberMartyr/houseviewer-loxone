import { createHash } from "node:crypto";
import { HouseInventorySchema, type HouseInventory } from "./index.js";

type RawRoom = {
  id?: unknown;
  name?: unknown;
  levelId?: unknown;
  polygon?: unknown;
};

type RawLevel = { id?: unknown; name?: unknown };
type RawHouse = { rooms?: unknown; levels?: unknown };

const asObject = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};

const nonEmptyString = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim().length > 0 ? value : undefined;

function stableFingerprint(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 16);
}

/**
 * Adapt the ArchitecturalHouse data shape without importing the viewer runtime.
 * Project/revision identity is supplied by the authorized host, never inferred
 * from render order or embedded in architectural JSON.
 */
export function adaptArchitecturalHouse(
  projectId: string,
  revisionId: string,
  input: unknown,
): HouseInventory {
  const raw = asObject(input) as RawHouse;
  const rooms = Array.isArray(raw.rooms) ? raw.rooms : [];
  const levels = Array.isArray(raw.levels) ? raw.levels : [];
  const levelById = new Map<string, RawLevel>();
  for (const value of levels) {
    const level = asObject(value) as RawLevel;
    const id = nonEmptyString(level.id);
    if (id && !levelById.has(id)) levelById.set(id, level);
  }

  const roomIdCounts = new Map<string, number>();
  for (const value of rooms) {
    const id = nonEmptyString(asObject(value).id);
    if (id) roomIdCounts.set(id, (roomIdCounts.get(id) ?? 0) + 1);
  }

  const fingerprintCounts = new Map<string, number>();
  const adaptedRooms = rooms.map((value) => {
    const room = asObject(value) as RawRoom;
    const sourceId = nonEmptyString(room.id);
    const fingerprint = stableFingerprint(room);
    const duplicateIndex = fingerprintCounts.get(fingerprint) ?? 0;
    fingerprintCounts.set(fingerprint, duplicateIndex + 1);
    const durable = sourceId !== undefined && roomIdCounts.get(sourceId) === 1;
    const id = durable
      ? sourceId
      : `review-only:${fingerprint}${duplicateIndex ? `:${duplicateIndex}` : ""}`;
    const levelId = nonEmptyString(room.levelId);
    const level = levelId ? levelById.get(levelId) : undefined;
    const polygon = Array.isArray(room.polygon)
      ? room.polygon.flatMap((point) => {
          const item = asObject(point);
          return typeof item.x === "number" && typeof item.z === "number"
            ? [{ x: item.x, z: item.z }]
            : [];
        })
      : undefined;
    return {
      id,
      ...(typeof room.name === "string" ? { label: room.name } : {}),
      ...(levelId ? { floorId: levelId } : {}),
      ...(typeof level?.name === "string" ? { floorLabel: level.name } : {}),
      identityIsDurable: durable,
      ...(!durable
        ? { identityNote: "This older or malformed room has no unique durable room ID; review it after each revision." }
        : {}),
      ...(polygon && polygon.length >= 3 ? { polygon } : {}),
    };
  });

  return HouseInventorySchema.parse({
    schemaVersion: 1,
    source: "houseviewer",
    projectId,
    revisionId,
    rooms: adaptedRooms,
  });
}
