import { describe, expect, it } from "vitest";
import type { HouseInventory, LoxoneInventory, MappingDecision } from "@houseviewer/contracts";
import { matchRooms, type AutomaticMapping } from "./index.js";

const house = (rooms: HouseInventory["rooms"]): HouseInventory => ({
  schemaVersion: 1,
  source: "houseviewer",
  projectId: "test-project",
  revisionId: "rev-1",
  rooms,
});
const loxone = (rooms: LoxoneInventory["rooms"]): LoxoneInventory => ({
  schemaVersion: 1,
  source: "loxone",
  inventoryVersion: "fixture-1",
  rooms,
  controls: [],
});
const room = (id: string, label: string, floorLabel?: string) => ({
  id,
  label,
  identityIsDurable: true,
  ...(floorLabel ? { floorLabel } : {}),
});

describe("room reconciliation", () => {
  it("uses Loxone descriptions to disambiguate duplicate rooms by floor", () => {
    const result = matchRooms(
      house([room("ground", "WC", "Gelijkvloers"), room("first", "WC", "Eerste verdieping")]),
      loxone([{ id: "wc", name: "WC", description: "WC boven" }]),
    );
    expect(result.automatic).toEqual([expect.objectContaining({ loxoneRoomId: "wc", houseRoomIds: ["first"] })]);
  });

  it("offers related and compound room names for review without guessing", () => {
    const result = matchRooms(
      house([room("utility", "Berging"), room("kitchen", "Keuken")]),
      loxone([{ id: "wash", name: "Wasplaats" }, { id: "dining", name: "EETHOEK / KEUKEN" }]),
    );
    expect(result.automatic).toHaveLength(0);
    expect(result.review).toEqual(expect.arrayContaining([
      expect.objectContaining({ loxoneRoomId: "wash", candidates: [expect.objectContaining({ houseRoomId: "utility" })] }),
      expect.objectContaining({ loxoneRoomId: "dining", candidates: [expect.objectContaining({ houseRoomId: "kitchen" })] }),
    ]));
  });

  it("recognizes hal and inkom hal as the same room", () => {
    const result = matchRooms(house([room("hall", "Inkom hal")]), loxone([{ id: "hal", name: "Hal" }]));
    expect(result.automatic).toEqual([expect.objectContaining({ loxoneRoomId: "hal", houseRoomIds: ["hall"] })]);
  });

  it("does not suggest a different numbered room as a spelling match", () => {
    const result = matchRooms(house([room("two", "Slaapkamer 2")]), loxone([{ id: "one", name: "Slaapkamer 1" }]));
    expect(result.review[0]?.candidates).toEqual([]);
  });

  it("auto-links unique exact Keuken and Dutch/English Living synonym names", () => {
    const result = matchRooms(
      house([room("kitchen", "Keuken"), room("living", "Woonkamer")]),
      loxone([{ id: "lox-kitchen", name: "Keuken" }, { id: "lox-living", name: "Living" }]),
    );
    expect(result.automatic.map((link) => [link.loxoneRoomId, link.houseRoomIds[0]])).toEqual([
      ["lox-kitchen", "kitchen"],
      ["lox-living", "living"],
    ]);
  });

  it("leaves two same-named bathrooms on separate floors as a focused question", () => {
    const result = matchRooms(
      house([room("bath-ground", "Badkamer", "Ground floor"), room("bath-first", "Badkamer", "First floor")]),
      loxone([{ id: "bath", name: "Badkamer" }]),
    );
    expect(result.automatic).toHaveLength(0);
    expect(result.review).toHaveLength(1);
    expect(result.review[0]?.candidates.map((candidate) => candidate.houseRoomId)).toEqual(["bath-first", "bath-ground"]);
  });

  it("does not automatically assign two Loxone rooms that compete for one target", () => {
    const result = matchRooms(
      house([room("bedroom", "Slaapkamer 1")]),
      loxone([{ id: "first", name: "Slaapkamer 1" }, { id: "second", name: "Slaapkamer 1!" }]),
    );
    expect(result.automatic).toHaveLength(0);
    expect(result.review).toHaveLength(2);
    expect(result.review.every((item) => item.reason.includes("claiming the same"))).toBe(true);
  });

  it("resolves a clear exact match before a lower-confidence synonym claims the same room", () => {
    const result = matchRooms(
      house([room("living", "Woonkamer")]),
      loxone([{ id: "synonym", name: "Living" }, { id: "exact", name: "Woonkamer" }]),
    );
    expect(result.automatic).toEqual([expect.objectContaining({ loxoneRoomId: "exact", houseRoomIds: ["living"] })]);
    expect(result.review).toEqual([expect.objectContaining({
      loxoneRoomId: "synonym",
      reason: expect.stringContaining("clearer"),
    })]);
  });

  it("keeps bedroom numbers distinct and blocks known floor conflicts", () => {
    const result = matchRooms(
      house([room("bedroom-1", "Slaapkamer 1", "First floor"), room("bedroom-2", "Slaapkamer 2", "First floor")]),
      loxone([{ id: "b1", name: "Slaapkamer 1" }, { id: "b2", name: "Slaapkamer 2" }]),
    );
    expect(result.automatic.map((link) => link.houseRoomIds[0])).toEqual(["bedroom-1", "bedroom-2"]);

    const conflict = matchRooms(
      house([room("bath", "Badkamer", "First floor")]),
      loxone([{ id: "bath", name: "Badkamer", floorLabel: "Ground floor" }]),
    );
    expect(conflict.automatic).toHaveLength(0);
    expect(conflict.review[0]?.reason).toContain("floor conflicts");
  });

  it("suggests spelling corrections without auto-activating a fuzzy link", () => {
    const result = matchRooms(
      house([room("kitchen", "Keuken")]),
      loxone([{ id: "kitchen", name: "Keukenn" }]),
    );
    expect(result.automatic).toHaveLength(0);
    expect(result.review[0]?.candidates[0]).toMatchObject({
      houseRoomId: "kitchen",
      reason: expect.stringContaining("spelling match"),
    });
  });

  it("preserves shared-zone and leave-unlinked decisions across inventory refreshes", () => {
    const decisions: MappingDecision[] = [
      { loxoneRoomId: "zone", kind: "link", houseRoomIds: ["living", "dining"], origin: "user", updatedAt: "2026-01-01T00:00:00Z" },
      { loxoneRoomId: "outdoor", kind: "leave-unlinked", houseRoomIds: [], origin: "user", updatedAt: "2026-01-01T00:00:00Z" },
    ];
    const result = matchRooms(
      house([room("living", "Woonkamer"), room("dining", "Eetkamer")]),
      loxone([{ id: "zone", name: "Leefruimte" }, { id: "outdoor", name: "Terras" }]),
      decisions,
    );
    expect(result.confirmed).toEqual([expect.objectContaining({ loxoneRoomId: "zone", houseRoomIds: ["dining", "living"] })]);
    expect(result.preservedDecisions).toEqual(expect.arrayContaining(decisions));
    expect(result.preservedDecisions).toHaveLength(decisions.length);
    expect(result.review).toHaveLength(0);
  });

  it("preserves a confirmed mapping when the Loxone room is renamed but retains its UUID", () => {
    const decisions: MappingDecision[] = [{
      loxoneRoomId: "same-uuid",
      kind: "link",
      houseRoomIds: ["bath"],
      origin: "user",
      updatedAt: "2026-01-01T00:00:00Z",
    }];
    const result = matchRooms(
      house([room("bath", "Badkamer")]),
      loxone([{ id: "same-uuid", name: "Nieuwe naam" }]),
      decisions,
    );
    expect(result.confirmed[0]?.houseRoomIds).toEqual(["bath"]);
  });

  it("returns a missing room binding to review after a replay split", () => {
    const decisions: MappingDecision[] = [{
      loxoneRoomId: "living-control-group",
      kind: "link",
      houseRoomIds: ["old-living"],
      origin: "user",
      updatedAt: "2026-01-01T00:00:00Z",
    }];
    const result = matchRooms(
      house([room("living-east", "Woonkamer oost"), room("living-west", "Woonkamer west")]),
      loxone([{ id: "living-control-group", name: "Leefruimte" }]),
      decisions,
    );
    expect(result.confirmed).toHaveLength(0);
    expect(result.review[0]?.reason).toContain("previously linked");
  });

  it("preserves an automatic binding by stable room ID and flags it when the room splits", () => {
    const previous: AutomaticMapping[] = [{
      loxoneRoomId: "living-control",
      houseRoomIds: ["living"],
      revisionLastVerified: "rev-1",
    }];
    const preserved = matchRooms(
      house([room("living", "Woonkamer reno", "Ground floor")]),
      loxone([{ id: "living-control", name: "Renamed Loxone room" }]),
      [],
      previous,
    );
    expect(preserved.automatic[0]).toMatchObject({
      loxoneRoomId: "living-control",
      houseRoomIds: ["living"],
      reason: expect.stringContaining("stable room identity"),
    });

    const split = matchRooms(
      house([room("living-east", "Woonkamer oost"), room("living-west", "Woonkamer west")]),
      loxone([{ id: "living-control", name: "Living" }]),
      [],
      previous,
    );
    expect(split.automatic).toHaveLength(0);
    expect(split.review[0]?.reason).toContain("previous automatic binding");
  });

  it("produces the same result regardless of inventory ordering", () => {
    const rooms = [room("a", "Keuken"), room("b", "Inkomhal")];
    const loxRooms = [{ id: "x", name: "Keuken" }, { id: "y", name: "Inkomhal" }];
    const first = matchRooms(house(rooms), loxone(loxRooms));
    const second = matchRooms(house([...rooms].reverse()), loxone([...loxRooms].reverse()));
    expect(second).toEqual(first);
  });
});
