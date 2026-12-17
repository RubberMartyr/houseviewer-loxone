import { describe, expect, it } from "vitest";
import { structureToInventory } from "../../bridge/src/loxone.js";
import { projectEnergy } from "./energy.js";

const readings: Record<string, number> = { grid: .889, pv: 0, bat: 0, branch7: .071, charge: 10 };
function calculate(values = readings, storageFormat = "%.0f %%", storageMax?: number) {
  const inventory = structureToInventory({ controls: {
    meter: { uuidAction: "storage-action", type: "Meter", states: { storage: "charge" },
      details: { storageFormat, storageMax } },
    efm: { type: "EFM", states: { Gpwr: "grid", Ppwr: "pv", Spwr: "bat", actual7: "branch7" },
      details: { actualFormat: "%.3fkW", rest: true, restName: "Remainder", nodes: [
        { nodeType: "Storage", title: "Battery", ctrlUuid: "storage-action" },
        { nodeType: "Group", title: "Studio", actualEfmState: "actual7",
          nodes: [{ nodeType: "Load", title: "Oven", actualEfmState: "actual7" }] },
      ] } },
  } }, true);
  const efm = inventory.controls.find(c => c.id === "efm")!;
  return projectEnergy(efm, inventory.controls, (c, key) => values[c?.stateIds[key] ?? ""]);
}
describe("EFM root-level loads and storage", () => {
  it("balances the root without counting children or depending on slot order", () => {
    expect(calculate()).toMatchObject({ consumptionW: 889, batteryW: 0, batteryPercent: 10,
      branches: [{ label: "Studio", watts: 71 }, { label: "Remainder", watts: 818 }] });
  });
  it("keeps partial readings unknown, and real zeros visible", () => {
    expect(calculate({ grid: .889, pv: 0, bat: 0 })).toMatchObject({
      consumptionW: 889, batteryPercent: null, branches: [{ watts: null }, { watts: null }],
    });
    expect(calculate({ ...readings, branch7: 0, charge: 0 })).toMatchObject({
      batteryPercent: 0, branches: [{ watts: 0 }, { watts: 889 }],
    });
  });
  it("handles export, battery charging, capacity-based SOC and unknown units", () => {
    expect(calculate({ ...readings, grid: -.2, pv: 1.2, bat: -.5, charge: 2 }, "kWh", 10))
      .toMatchObject({ consumptionW: 500, batteryPercent: 20 });
    expect(calculate(readings, "kWh").batteryPercent).toBeNull();
  });
});
