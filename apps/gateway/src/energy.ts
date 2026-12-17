import type { LoxoneControl } from "@houseviewer/contracts";

type Read = (control: LoxoneControl | undefined, key: string) => number | undefined;

function powerFactor(format?: string): number | undefined {
  const unit = format?.replace(/%[-+#0 ']*\d*(?:\.\d+)?[a-zA-Z]/gu, "").trim();
  if (/^kw$/iu.test(unit ?? "")) return 1000;
  if (/^w$/iu.test(unit ?? "")) return 1;
}

export function projectEnergy(
  efm: LoxoneControl, controls: LoxoneControl[], read: Read,
  loadOverride?: LoxoneControl, storageOverride?: LoxoneControl,
) {
  const flow = efm.energyFlow;
  const watts = (meter: LoxoneControl | undefined, key: string) => {
    const value = read(meter, key);
    const factor = powerFactor(meter?.format);
    return value === undefined || factor === undefined ? null : value * factor;
  };
  const lookup = (uuid?: string) => uuid
    ? controls.find((c) => c.id === uuid || c.actionUuid === uuid) : undefined;
  const gridW = watts(efm, "Gpwr"), solarW = watts(efm, "Ppwr"), batteryW = watts(efm, "Spwr");
  // Positive grid and storage values supply the house; negative values export or charge.
  const balance = gridW !== null && solarW !== null && batteryW !== null
    ? gridW + solarW + batteryW : null;
  const consumptionW = watts(efm, "Cpwr") ?? (balance !== null && balance >= 0 ? balance : null);
  const loadTypes = ["load", "group", "wallbox"];
  const nodes = flow?.nodes ?? [];
  const loads = nodes.filter((node) => loadTypes.includes(node.nodeType.toLowerCase()));
  const branches = loads.map((node) => ({
    label: node.title || lookup(node.ctrlUuid)?.name || "Verbruik",
    watts: (node.actualEfmState ? watts(efm, node.actualEfmState) : null)
      ?? watts(lookup(node.ctrlUuid), "actual"),
  }));
  if (loadOverride) {
    // Use the selected physical meter in place of its branch, or as the breakdown
    // when the structure cannot identify the branch. Never count it twice.
    const index = loads.findIndex((node) => lookup(node.ctrlUuid)?.id === loadOverride.id);
    const branch = { label: loadOverride.name ?? "Verbruik", watts: watts(loadOverride, "actual") };
    if (index >= 0) branches[index] = branch;
    else branches.splice(0, branches.length, branch);
  }
  if (flow?.rest) {
    const knownTypes = [...loadTypes, "grid", "production", "storage"];
    const complete = nodes.every((node) => knownTypes.includes(node.nodeType.toLowerCase()))
      && branches.every((branch) => branch.watts !== null);
    branches.push({
      label: flow.restName || "Other",
      watts: complete && consumptionW !== null
        ? consumptionW - branches.reduce((sum, branch) => sum + (branch.watts ?? 0), 0) : null,
    });
  }
  const storageNodes = nodes.filter((node) => node.nodeType.toLowerCase() === "storage");
  const storage = storageOverride ?? (storageNodes.length === 1 ? lookup(storageNodes[0]?.ctrlUuid) : undefined);
  const level = read(storage, "storage");
  const storageFormat = storage?.storageFormat ?? flow?.storageFormat;
  const percentUnit = storageFormat?.replace(/%[-+0 #]*\d*(?:\.\d+)?[fFeEgG]/gu, "").trim();
  const percent = level === undefined ? null : percentUnit === "%" || percentUnit === "%%" ? level
    : storage?.storageMax ? 100 * level / storage.storageMax : null;
  return {
    gridW, solarW, batteryW, consumptionW, branches,
    batteryPercent: percent !== null && percent >= 0 && percent <= 100 ? percent : null,
    tariffEurPerKWh: null,
  };
}
