import { describe, expect, it } from "vitest";
import { visibleLoxoneRoomIds } from "./visible-rooms.js";

describe("visible Loxone rooms", () => {
  it("hides rooms without controls and restores them when the filter is off", () => {
    const rooms = [{ id: "occupied" }, { id: "empty" }, { id: "missing" }];
    const controls = { occupied: [{ id: "control" }], empty: [] };
    expect([...visibleLoxoneRoomIds(rooms, controls, true)]).toEqual(["occupied"]);
    expect([...visibleLoxoneRoomIds(rooms, controls, false)]).toEqual(["occupied", "empty", "missing"]);
  });
});
