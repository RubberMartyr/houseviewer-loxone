import { describe, expect, it } from "vitest";
import { adaptArchitecturalHouse } from "./houseviewer.js";

describe("ArchitecturalHouse inventory adapter", () => {
  it("retains durable room/floor identity, names, and geometry", () => {
    const result = adaptArchitecturalHouse("project", "revision", {
      levels: [{ id: "floor-1", name: "First floor" }],
      rooms: [{
        id: "room-1",
        name: "Study",
        levelId: "floor-1",
        polygon: [{ x: 0, z: 0 }, { x: 1, z: 0 }, { x: 1, z: 1 }],
      }],
    });
    expect(result.rooms[0]).toMatchObject({
      id: "room-1",
      label: "Study",
      floorId: "floor-1",
      floorLabel: "First floor",
      identityIsDurable: true,
      polygon: [{ x: 0, z: 0 }, { x: 1, z: 0 }, { x: 1, z: 1 }],
    });
  });

  it("keeps an absent label distinct and marks incomplete or duplicate identities review-only", () => {
    const result = adaptArchitecturalHouse("project", "revision", {
      levels: [],
      rooms: [{ polygon: [] }, { id: "duplicate" }, { id: "duplicate", name: "" }],
    });
    expect(result.rooms[0]).not.toHaveProperty("label");
    expect(result.rooms.every((room) => !room.identityIsDurable)).toBe(true);
    expect(result.rooms[0]?.identityNote).toContain("no unique durable room ID");
  });
});
