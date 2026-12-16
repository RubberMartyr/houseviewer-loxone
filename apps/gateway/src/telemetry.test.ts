import { describe, expect, it } from "vitest";
import { structureToInventory } from "../../bridge/src/loxone.js";
import { projectTelemetry } from "./telemetry.js";
import type { GatewayState } from "./store.js";

const structure = {
  rooms: { living: { name: "Living" } },
  controls: {
    climate: { type: "IRoomControllerV2", room: "living", states: { tempActual: "actual", tempTarget: "target", comfortTemperature: "comfort" } },
    digital: { type: "InfoOnlyDigital", room: "living", states: { value: "digital" } },
    door: { type: "Intercom", states: { bell: "bell" } },
    garden: { type: "Irrigation", states: { currentZone: "zone", zones: "zones" } },
    security: { type: "Alarm", states: { armed: "armed", level: "alarm" } },
    smoke: { type: "SmokeAlarm", states: { level: "level", alarmCause: "cause" } },
  },
};

function state(): GatewayState {
  const rawStates = Object.fromEntries(Object.entries({ actual: 20.4, target: 18, comfort: 21.5, digital: 1, bell: 0, zone: 0, armed: 1, alarm: 0, level: 2, cause: 3 }).map(
    ([id, value]) => [id, { event: { type: "value", id, value }, updatedAt: "2026-01-01T00:00:00Z" }],
  ));
  return {
    schemaVersion: 1, projectId: "test", currentRevision: "current", architecturalHouse: {},
    house: { schemaVersion: 1, source: "houseviewer", projectId: "test", revisionId: "1", rooms: [{ id: "room", label: "Living", identityIsDurable: true }] },
    loxone: structureToInventory(structure, true), decisions: [], automaticMappings: [], version: 1,
    pairings: [], installations: [{ id: "i", tokenHash: "hash", projectId: "test", lastSeenAt: "2026-01-01T00:01:00Z" }],
    states: {}, commands: [], rawStates,
  };
}
const links = [{ loxoneRoomId: "living", houseRoomIds: ["room"] }];

describe("live telemetry projection", () => {
  it("uses the current target rather than comfort, and never treats a digital input as temperature", () => {
    const data = state();
    expect(data.loxone.controls.find((control) => control.id === "digital")?.capabilities).toEqual([]);
    expect(projectTelemetry(data, links, true).rooms[0]).toMatchObject({
      temperatureC: 20.4, heating: { targetC: 18, active: null, demandPct: null },
    });
    data.rawStates!.target = { event: { type: "value", id: "target", value: 19 }, updatedAt: "2026-01-01T00:02:00Z" };
    expect(projectTelemetry(data, links, true).rooms[0]?.heating?.targetC).toBe(19);
  });

  it("shows current house events independently of rooms and does not infer a clear alarm from missing data", () => {
    const data = state();
    data.rawStates!.zones = { event: { type: "text", id: "zones", icon: "", value: '[{"id":0,"name":"Garden"}]' }, updatedAt: "2026-01-01T00:01:00Z" };
    const statuses = projectTelemetry(data, [], true).houseStatuses;
    expect(statuses).toMatchObject({ intercom: { state: "idle" }, irrigation: { state: "active", zone: "Garden" }, alarm: { state: "armed" }, fireWater: { state: "fireAndWater" } });
    data.rawStates!.bell = { event: { type: "value", id: "bell", value: 1 }, updatedAt: "2026-01-01T00:02:00Z" };
    data.rawStates!.alarm = { event: { type: "value", id: "alarm", value: 1 }, updatedAt: "2026-01-01T00:02:00Z" };
    expect(projectTelemetry(data, [], true).houseStatuses).toMatchObject({ intercom: { state: "ringing" }, alarm: { state: "alarm" } });
    delete data.rawStates!.cause;
    delete data.rawStates!.level;
    expect(projectTelemetry(data, [], true).houseStatuses?.fireWater?.state).toBeNull();
    expect(projectTelemetry(data, links, false)).toMatchObject({
      rooms: [{ temperatureC: null, heating: { targetC: null } }],
      houseStatuses: { intercom: { state: null }, irrigation: { state: null }, alarm: { state: null }, fireWater: { state: null } },
    });
  });

  it("does not hide an active alarm or irrigation zone when another source is missing", () => {
      const data = state();
      data.loxone.controls.push(
        { id: "smoke-2", type: "SmokeAlarm", stateIds: { level: "missing-level", alarmCause: "missing-cause" }, capabilities: [], actionIds: {} },
        { id: "garden-2", type: "Irrigation", stateIds: { currentZone: "missing-zone" }, capabilities: [], actionIds: {} },
      );
      expect(projectTelemetry(data, [], true).houseStatuses).toMatchObject({
        irrigation: { state: "active" }, fireWater: { state: "fireAndWater" },
      });
      data.rawStates!.zone = { event: { type: "value", id: "zone", value: -1 }, updatedAt: "2026-01-01T00:02:00Z" };
      data.rawStates!.level = { event: { type: "value", id: "level", value: 0 }, updatedAt: "2026-01-01T00:02:00Z" };
      data.rawStates!.cause = { event: { type: "value", id: "cause", value: 0 }, updatedAt: "2026-01-01T00:02:00Z" };
      expect(projectTelemetry(data, [], true).houseStatuses).toMatchObject({
        irrigation: { state: null }, fireWater: { state: null },
    });
  });
});
