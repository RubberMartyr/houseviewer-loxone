import { describe, expect, it } from "vitest";
import { structureToInventory } from "../../bridge/src/loxone.js";
import { projectTelemetry } from "./telemetry.js";
import type { GatewayState } from "./store.js";

const structure = {
  rooms: { living: { name: "Living" } },
  controls: {
    climate: { type: "IRoomControllerV2", room: "living", uuidAction: "controller-action", states: { tempActual: "actual", tempTarget: "target", comfortTemperature: "comfort", activeMode: "active-mode" } },
    climateController: { type: "ClimateController", states: { controls: "climate-controls" } },
    digital: { type: "InfoOnlyDigital", room: "living", states: { value: "digital" } },
    door: { type: "Intercom", states: { bell: "bell" } },
    garden: { type: "Irrigation", states: { currentZone: "zone", zones: "zones" } },
    security: { type: "Alarm", states: { armed: "armed", level: "alarm" } },
    smoke: { type: "SmokeAlarm", states: { level: "level", alarmCause: "cause" } },
  },
};

function state(): GatewayState {
  const rawStates: NonNullable<GatewayState["rawStates"]> = Object.fromEntries(Object.entries({ actual: 20.4, target: 18, comfort: 21.5, "active-mode": 1, digital: 1, bell: 0, zone: 0, armed: 1, alarm: 0, level: 2, cause: 3 }).map(
    ([id, value]) => [id, { event: { type: "value", id, value }, updatedAt: "2026-01-01T00:00:00Z" }],
  ));
  rawStates["climate-controls"] = { event: { type: "text", id: "climate-controls", icon: "", value: '[{"uuid":"controller-action","demand":1}]' }, updatedAt: "2026-01-01T00:00:00Z" };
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
      temperatureC: 20.4, heating: { targetC: 18, active: null, demandPct: null, operation: "heating", mode: "Comfort" },
    });

    data.rawStates!.target = { event: { type: "value", id: "target", value: 19 }, updatedAt: "2026-01-01T00:02:00Z" };
    expect(projectTelemetry(data, links, true).rooms[0]?.heating?.targetC).toBe(19);
  });

  it("maps only documented per-room climate demand states and leaves incomplete demand unknown", () => {
    const data = state();
    const project = () => projectTelemetry(data, links, true).rooms[0]?.heating;
    const demandEvent = data.rawStates!["climate-controls"]!.event as { type: "text"; id: string; icon: string; value: string };
    demandEvent.value = '[{"uuid":"controller-action","demand":-1}]';
    expect(project()?.operation).toBe("cooling");
    demandEvent.value = '[{"uuid":"controller-action","demand":0}]';
    expect(project()?.operation).toBe("idle");
    expect(project()?.demandPct).toBeNull();
    data.loxone.controls.push({ id: "climate-2", type: "ClimateController", stateIds: { controls: "missing-controls" }, capabilities: [], actionIds: {} });
    expect(project()?.operation).toBeUndefined();
    data.loxone.controls.pop();
    delete data.rawStates!["climate-controls"];
    expect(project()?.operation).toBeUndefined();
    data.rawStates!["climate-controls"] = { event: { type: "text", id: "climate-controls", icon: "", value: '[{"uuid":"controller-action","demand":1},{"uuid":"controller-action","demand":-1}]' }, updatedAt: "2026-01-01T00:00:00Z" };
    expect(project()?.operation).toBeUndefined();
    expect(project()?.active).toBeNull();
  });

  it("uses only the documented active mode values on legacy room controllers", () => {
    const data = state();
    const climate = data.loxone.controls.find((item) => item.id === "climate")!;
    climate.type = "IRoomController";
    climate.stateIds = { tempActual: "actual", tempTarget: "target", mode: "legacy-mode" };
    data.rawStates!["legacy-mode"] = { event: { type: "value", id: "legacy-mode", value: 1 }, updatedAt: "2026-01-01T00:00:00Z" };
    const project = () => projectTelemetry(data, links, true).rooms[0]?.heating;
    expect(project()?.operation).toBe("heating");
    data.rawStates!["legacy-mode"]!.event = { type: "value", id: "legacy-mode", value: 2 };
    expect(project()?.operation).toBe("cooling");
    data.rawStates!["legacy-mode"]!.event = { type: "value", id: "legacy-mode", value: 0 };
    expect(project()?.operation).toBe("idle");
    delete data.rawStates!["legacy-mode"];
    expect(project()?.operation).toBeUndefined();
  });

  it("converts values explicitly marked Fahrenheit before sending Celsius fields", () => {
    const data = state();
    const climate = data.loxone.controls.find((item) => item.id === "climate")!;
    climate.format = "°F";
    data.rawStates!.actual!.event = { type: "value", id: "actual", value: 68 };
    data.rawStates!.target!.event = { type: "value", id: "target", value: 64 };
    expect(projectTelemetry(data, links, true).rooms[0]).toMatchObject({
      temperatureC: 20,
      heating: { targetC: 17.77777777777778 },
    });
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
