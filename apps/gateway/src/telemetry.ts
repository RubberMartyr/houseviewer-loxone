import type { LoxoneControl } from "@houseviewer/contracts";
import type { HouseStatuses, RoomSnapshot } from "@ive/houseviewer";
import type { GatewayState } from "./store.js";
import { resolveSources } from "./telemetry-sources.js";

type Link = { loxoneRoomId: string; houseRoomIds: string[] };
type StatusKind = "intercom" | "irrigation" | "alarm" | "fireWater";
const types: Record<StatusKind, string[]> = {
  intercom: ["Intercom", "IntercomV2"],
  irrigation: ["Irrigation"],
  alarm: ["Alarm"],
  fireWater: ["SmokeAlarm"],
};

export function projectTelemetry(state: GatewayState, links: Link[], connected: boolean): RoomSnapshot {
  const raw = connected ? state.rawStates ?? {} : {};
  const controls = state.loxone.controls;
  const selection = state.telemetrySources ?? {};
  const resolved = resolveSources(state.house, state.loxone, links, selection);
  const source = (key: string) => controls.find((control) => control.id === resolved[key]?.sourceIds[0] &&
    resolved[key]?.status !== "broken");
  const reading = (control: LoxoneControl | undefined, key: string): number | undefined => {
    const uuid = control?.stateIds[key];
    const event = uuid ? raw[uuid]?.event : undefined;
    if (!event || typeof event !== "object" || !("type" in event) || event.type !== "value" ||
      !("value" in event) || typeof event.value !== "number" || !Number.isFinite(event.value)) return undefined;
    return event.value;
  };
  const boolean = (control: LoxoneControl | undefined, key: string): boolean | undefined => {
    const value = reading(control, key);
    return value === 0 ? false : value === 1 ? true : undefined;
  };
  const textValue = (control: LoxoneControl | undefined, key: string): string | undefined => {
    const uuid = control?.stateIds[key];
    const event = uuid ? raw[uuid]?.event : undefined;
    return event && typeof event === "object" && "type" in event && event.type === "text" &&
      "value" in event && typeof event.value === "string" ? event.value : undefined;
  };
  const demandFor = (controller: LoxoneControl | undefined, roomController: LoxoneControl): -1 | 0 | 1 | null | undefined => {
    if (!roomController.actionUuid) return null;
    const encoded = textValue(controller, "controls");
    if (!encoded) return null;
    try {
      const entries: unknown = JSON.parse(encoded);
      if (!Array.isArray(entries)) return null;
      const match = entries.filter((entry: unknown) =>
        entry !== null && typeof entry === "object" && "uuid" in entry &&
        typeof entry.uuid === "string" && entry.uuid.toLowerCase().replaceAll("-", "") === roomController.actionUuid!.toLowerCase().replaceAll("-", ""));
      if (!match.length) return undefined;
      if (match.length !== 1 || typeof match[0] !== "object" || match[0] === null || !("demand" in match[0])) return null;
      const demand = match[0].demand;
      return demand === -1 || demand === 0 || demand === 1 ? demand : null;
    } catch {
      console.warn("Invalid climate-controller controls state received from Miniserver.");
      return null;
    }
  };
  const loc = (control?: LoxoneControl) => control?.roomId
    ? state.loxone.rooms.find((room) => room.id === control.roomId)?.name
    : undefined;
  const statuses: HouseStatuses = {};
  for (const kind of Object.keys(types) as StatusKind[]) {
    const selected = selection[kind];
    const eligible = controls.filter((control) => types[kind].includes(control.type ?? "") ||
      (selected === control.id && kind === "irrigation" && (control.type === "Switch" ||
        control.type === "InfoOnlyDigital" && Boolean(control.stateIds.active))));
    const control = source(kind);
    const location = loc(control);
    if (kind === "intercom") {
      const bell = boolean(control, "bell");
      statuses.intercom = { state: bell === undefined ? null : bell ? "ringing" : "idle", ...(location ? { location } : {}) };
    } else if (kind === "irrigation") {
      const sources = selected ? (control ? [control] : []) : eligible;
      const sourceValues = sources.map((source) => ({
        source,
        zone: source.type === "Irrigation" ? reading(source, "currentZone") : undefined,
        active: source.type === "Switch" || source.type === "InfoOnlyDigital" ? boolean(source, "active") : undefined,
      }));
      const activeSource = sourceValues.find(({ zone, active }) => active === true ||
        zone !== undefined && Number.isInteger(zone) && zone >= 0 && zone <= 8);
      const zone = activeSource?.zone;
      const zoneControl = activeSource?.source;
      let zoneName: string | undefined;
      const zoneEvent = zoneControl?.stateIds.zones ? raw[zoneControl.stateIds.zones]?.event : undefined;
      if (zone !== undefined && zone >= 0 && zone <= 7 && zoneEvent && typeof zoneEvent === "object" &&
        "type" in zoneEvent && zoneEvent.type === "text" && "value" in zoneEvent && typeof zoneEvent.value === "string") {
        try {
          const zones: unknown = JSON.parse(zoneEvent.value);
          if (Array.isArray(zones)) {
            const match: unknown = zones.find((item: unknown) =>
              item !== null && typeof item === "object" && "id" in item && item.id === zone);
            if (match && typeof match === "object" && "name" in match && typeof match.name === "string") zoneName = match.name;
          }
        } catch {
          console.warn("Invalid irrigation zones state received from Miniserver.");
        }
      }
      const allOff = sourceValues.length > 0 && sourceValues.every(({ zone, active }) => zone === -1 || active === false);
      const irrigationLocation = loc(zoneControl) ?? location;
      statuses.irrigation = { state: activeSource ? "active" : allOff ? "off" : null, ...(irrigationLocation ? { location: irrigationLocation } : {}), ...(zoneName ? { zone: zoneName } : {}) };
    } else if (kind === "alarm") {
      const level = reading(control, "level");
      const armed = boolean(control, "armed");
      statuses.alarm = { state: level !== undefined && level > 0 ? "alarm" : level === 0 && armed !== undefined ? armed ? "armed" : "disarmed" : null, ...(location ? { location } : {}) };
    } else {
      const smokeSources = selected ? (control ? [control] : []) : eligible;
      const smokeValues = smokeSources.map((source) => ({ level: reading(source, "level"), cause: reading(source, "alarmCause") }));
      const fireControl = controls.find((entry) => entry.id === selection.fire && entry.type === "Switch");
      const waterControl = controls.find((entry) => entry.id === selection.water && entry.type === "Switch");
      const fireInput = boolean(fireControl, "active");
      const waterInput = boolean(waterControl, "active");
      let result: "ok" | "fire" | "water" | "fireAndWater" | "alarm" | null = null;
      if (smokeValues.some(({ level, cause }) => (level !== undefined && level > 0) || (cause !== undefined && cause > 0)) || fireInput || waterInput) {
        const fire = fireInput || smokeValues.some(({ cause }) => cause !== undefined && (cause & 1) !== 0);
        const water = waterInput || smokeValues.some(({ cause }) => cause !== undefined && (cause & 2) !== 0);
        result = fire && water ? "fireAndWater" : fire ? "fire" : water ? "water" : "alarm";
      } else if ((!selection.fireWater || control) && (!selection.fire || fireControl) && (!selection.water || waterControl) &&
        (smokeSources.length > 0 || fireControl || waterControl) &&
        smokeValues.every(({ level, cause }) => level === 0 && cause === 0) &&
        (!fireControl || fireInput === false) && (!waterControl || waterInput === false)) result = "ok";
      statuses.fireWater = { state: result, ...(location ? { location } : {}) };
    }
  }
  const rooms = state.house.rooms.map((room) => {
    const loxoneIds = links.filter((link) => link.houseRoomIds.includes(room.id)).map((link) => link.loxoneRoomId);
    const control = source(`climate:${room.id}`);
    const sensor = source(`temperature:${room.id}`);
    const actual = reading(sensor, "value") ?? reading(control, "tempActual");
    const target = reading(control, "tempTarget");
    const activeMode = control?.type === "IRoomControllerV2" ? reading(control, "activeMode") : undefined;
    const mode = activeMode === undefined ? undefined : ["Eco", "Comfort", "Gebouwbescherming", "Handmatig", "Uit"][activeMode];
    const climateControllers = controls.filter((item) => item.type === "ClimateController" || item.type === "ClimateControllerUS");
    const demandResults = control?.type === "IRoomControllerV2"
      ? climateControllers.map((controller) => demandFor(controller, control))
      : [];
    const demands = demandResults.filter((value): value is -1 | 0 | 1 => value !== undefined && value !== null);
    const operation = demands.length > 0 && demandResults.every((value) => value !== null) && demands.every((value) => value === demands[0])
      ? demands[0] === 1 ? "heating" as const : demands[0] === -1 ? "cooling" as const : "idle" as const
      : control?.type === "IRoomController" && (reading(control, "mode") === 0 || reading(control, "mode") === 1 || reading(control, "mode") === 2)
        ? (["idle", "heating", "cooling"] as const)[reading(control, "mode")!] : undefined;
    const toC = (value: number | undefined, source?: LoxoneControl) => value === undefined ? null : source?.format?.includes("°F") ? (value - 32) * 5 / 9 : value;
    const lights = controls.filter((item) => item.roomId && loxoneIds.includes(item.roomId) && item.type === "Switch" &&
      !(state.lightExclusions ?? []).includes(item.id) && !Object.values(selection).includes(item.id));
    const lightStates = lights.map((item) => boolean(item, "active"));
    return {
      roomId: room.id, temperatureC: toC(actual, reading(sensor, "value") === undefined ? control : sensor), humidityPct: null,
      lights: lights.length && lightStates.every((item) => item !== undefined)
        ? { on: lightStates.filter(Boolean).length, total: lights.length } : null,
      ...(control ? { heating: { targetC: toC(target, control), demandPct: null, active: null, ...(operation ? { operation } : {}), ...(mode ? { mode } : {}) } } : {}),
    };
  });
  const timestamps = connected
    ? state.installations.filter((entry) => !entry.revokedAt).flatMap((entry) => entry.lastSeenAt ? [entry.lastSeenAt] : [])
    : Object.values(state.rawStates ?? {}).map((entry) => entry.updatedAt);
  const energyControl = source("energy");
  const formatWithoutPrintf = energyControl?.format?.replace(/%[-+#0 ']*\d*(?:\.\d+)?[a-zA-Z]/giu, "").trim();
  const unit = formatWithoutPrintf?.match(/(?:^|[^a-z])(kW|W)(?:$|[^a-z])/iu)?.[1]?.toLowerCase();
  const watts = (key: string): number | null => {
    const value = reading(energyControl, key);
    return value === undefined || !unit ? null : value * (unit === "kw" ? 1000 : 1);
  };
  return {
    measuredAt: timestamps.sort().at(-1) ?? new Date(0).toISOString(), rooms, houseStatuses: statuses,
    ...(energyControl ? { energy: {
      consumptionW: watts("Cpwr"), gridW: watts("Gpwr"), solarW: watts("Ppwr"), batteryW: watts("Spwr"),
      batteryPercent: null, tariffEurPerKWh: null,
    } } : {}),
  };
}
