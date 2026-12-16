import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { structureToInventory } from "./loxone.js";

describe("Loxone structure inventory adapter", () => {
  it("preserves room descriptions from the Miniserver", () => {
    const inventory = structureToInventory({
      rooms: {
        first: { name: "WC", desc: "Boven" },
        second: { name: "Hal", description: "Gelijkvloers" },
      },
      controls: {},
    });
    expect(inventory.rooms).toEqual([
      { id: "first", name: "WC", description: "Boven" },
      { id: "second", name: "Hal", description: "Gelijkvloers" },
    ]);
  });

  it("flattens nested controls without duplicating parents and keeps unassigned unknown controls", () => {
    const fixture = JSON.parse(readFileSync(resolve(process.cwd(), "fixtures/loxone-structure.json"), "utf8")) as unknown;
    const inventory = structureToInventory(fixture);
    expect(inventory.rooms.length).toBe(7);
    expect(inventory.controls.some((control) => control.id === "10000001-0000-0000-0000-000000000001")).toBe(false);
    const nested = inventory.controls.find((control) => control.id === "20000001-0000-0000-0000-000000000001");
    expect(nested).toMatchObject({ roomId: "00000001-0000-0000-0000-000000000001", capabilities: ["switch"] });
    const unknown = inventory.controls.find((control) => control.type === "UnknownFixtureType");
    expect(unknown).toMatchObject({ capabilities: [], stateIds: { custom: expect.any(String) } });
    expect(unknown?.roomId).toBeUndefined();
  });
});
