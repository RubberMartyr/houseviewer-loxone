import type { HouseInventory, LoxoneControl, LoxoneInventory } from "@houseviewer/contracts";

type Link = { loxoneRoomId: string; houseRoomIds: string[] };
export type SourceResolution = {
  status: "automatic" | "explicit" | "ambiguous" | "missing" | "broken";
  sourceIds: string[];
  candidates: string[];
};

const sourceTypes: Record<string, string[]> = {
  intercom: ["Intercom", "IntercomV2"],
  irrigation: ["Irrigation", "Switch", "InfoOnlyDigital"],
  alarm: ["Alarm"],
  fireWater: ["SmokeAlarm"],
  fire: ["Switch"],
  water: ["Switch"],
  energy: ["EnergyFlowMonitor", "EFM"],
  energyLoad: ["Meter"],
  energyStorage: ["Meter"],
  climate: ["IRoomController", "IRoomControllerV2"],
  temperature: ["InfoOnlyAnalog"],
};

export function sourceKeys(house: HouseInventory): string[] {
  return [
    "intercom", "irrigation", "alarm", "fireWater", "fire", "water", "energy", "energyLoad", "energyStorage",
    ...house.rooms.flatMap((room) => [`climate:${room.id}`, `temperature:${room.id}`]),
  ];
}

export function isCompatibleSource(key: string, control: LoxoneControl): boolean {
  const type = key.startsWith("climate:") ? "climate" : key.startsWith("temperature:") ? "temperature" : key;
  if (!sourceTypes[type]?.includes(control.type ?? "")) return false;
  if (type === "irrigation" && control.type === "InfoOnlyDigital") return Boolean(control.stateIds.active);
  if (type === "energyStorage") return Boolean(control.stateIds.storage);
  if (type === "energyLoad") return Boolean(control.stateIds.actual);
  return true;
}

export function resolveSources(
  house: HouseInventory,
  loxone: LoxoneInventory,
  links: Link[],
  selection: Record<string, string>,
): Record<string, SourceResolution> {
  return Object.fromEntries(sourceKeys(house).map((key) => {
    const compatible = loxone.controls.filter((control) => isCompatibleSource(key, control));
    const roomId = key.startsWith("climate:") ? key.slice("climate:".length)
      : key.startsWith("temperature:") ? key.slice("temperature:".length) : undefined;
    const linkedRooms = new Set(links.filter((link) => roomId && link.houseRoomIds.includes(roomId)).map((link) => link.loxoneRoomId));
    const candidates = [...compatible].sort((a, b) =>
      Number(!a.roomId || !linkedRooms.has(a.roomId)) - Number(!b.roomId || !linkedRooms.has(b.roomId)) ||
      (a.name ?? a.id).localeCompare(b.name ?? b.id) || a.id.localeCompare(b.id),
    );
    const selected = selection[key];
    if (selected) {
      return [key, { status: compatible.some((item) => item.id === selected) ? "explicit" : "broken",
        sourceIds: [selected], candidates: candidates.map((item) => item.id) }];
    }
    const automatic = compatible.filter((control) => {
      if (key === "energyStorage" || key === "energyLoad" || key.startsWith("temperature:") || key === "fire" || key === "water") return false;
      if (key.startsWith("climate:")) return Boolean(control.roomId && linkedRooms.has(control.roomId));
      if (key === "irrigation") return control.type === "Irrigation";
      return true;
    });
    const aggregate = key === "irrigation" || key === "fireWater";
    const status = automatic.length === 1 || aggregate && automatic.length > 1 ? "automatic" : automatic.length > 1 ? "ambiguous" : "missing";
    return [key, { status, sourceIds: status === "automatic" ? automatic.map((item) => item.id) : [], candidates: candidates.map((item) => item.id) }];
  }));
}
