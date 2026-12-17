import { useState } from "react";
import type { HouseInventory, LoxoneControl } from "@houseviewer/contracts";

type Resolution = {
  status: "automatic" | "explicit" | "ambiguous" | "missing" | "broken";
  sourceIds: string[];
  candidates: string[];
};
type Props = {
  house: HouseInventory;
  controls: LoxoneControl[];
  loxoneRooms: Array<{ id: string; name?: string }>;
  resolution: Record<string, Resolution>;
  rawStateTimes: Record<string, string>;
  connected: boolean;
  lightExclusions: string[];
  onSelect: (key: string, value: string) => Promise<void>;
  onExclude: (ids: string[]) => Promise<void>;
  onError: (error: unknown) => void;
};

const globalRows = [
  ["intercom", "Intercom"], ["irrigation", "Irrigation"], ["alarm", "Intrusion alarm"],
  ["fireWater", "Fire/water alarm"], ["energy", "Energy"],
] as const;

export function TelemetrySources(props: Props) {
  const [issuesOnly, setIssuesOnly] = useState(false);
  const [editing, setEditing] = useState("");
  const [query, setQuery] = useState("");
  const byId = new Map(props.controls.map((control) => [control.id, control]));
  const roomName = (control?: LoxoneControl) =>
    props.loxoneRooms.find((room) => room.id === control?.roomId)?.name ?? "Unassigned";
  const issue = (key: string) => ["ambiguous", "broken", "missing"].includes(props.resolution[key]?.status ?? "missing");
  const describe = (key: string) => {
    const result = props.resolution[key];
    const control = byId.get(result?.sourceIds[0] ?? "");
    const status = result?.status ?? "missing";
    const last = control && Object.values(control.stateIds).map((id) => props.rawStateTimes[id])
      .filter((time): time is string => Boolean(time)).sort().at(-1);
    return <span className="source-description">
      <strong>{control ? `${control.name ?? control.id}${result && result.sourceIds.length > 1 ? ` (+${result.sourceIds.length - 1})` : ""}` : status === "broken" ? result?.sourceIds[0] : "No source selected"}</strong>
      {control && <small>{roomName(control)} · {control.type ?? "Unknown type"} · {control.id}</small>}
      <small><b>{status}</b>{control && (props.connected && last ? ` · Last update ${new Date(last).toLocaleString()}` : " · Waiting for data")}</small>
    </span>;
  };
  const row = (key: string, label: string) => <div className="source-row" key={key}>
    <span className="source-label">{label}</span>{describe(key)}
    <button className="secondary compact" onClick={() => { setEditing(key); setQuery(""); }}>Change</button>
  </div>;
  const floors = [...new Set(props.house.rooms.map((room) => room.floorLabel ?? "Floor unknown"))];
  const picker = props.resolution[editing];
  const options = (picker?.candidates ?? []).map((id) => byId.get(id)).filter((control): control is LoxoneControl => Boolean(control))
    .filter((control) => `${control.name ?? ""} ${roomName(control)} ${control.type ?? ""} ${control.id}`.toLocaleLowerCase().includes(query.toLocaleLowerCase()));
  const choose = (value: string) => {
    void props.onSelect(editing, value).then(() => setEditing("")).catch(props.onError);
  };

  return <section className="card controls telemetry-overview">
    <div className="section-title"><div><p className="eyebrow">LIVE DATA</p><h2>Telemetry sources</h2></div>
      <label><input type="checkbox" checked={issuesOnly} onChange={(event) => setIssuesOnly(event.target.checked)} /> Issues only</label>
    </div>
    <p className="muted small">Mappings and connection status are independent. Sources are read-only.</p>
    {globalRows.filter(([key]) => !issuesOnly || issue(key) || key === "fireWater" &&
      (props.resolution.fire?.status === "broken" || props.resolution.water?.status === "broken")).map(([key, label]) =>
      <div key={key}>{row(key, label)}
        {key === "energy" && <details className="source-details"><summary>Meter overrides (optional)</summary>{row("energyLoad", "Consumption branch meter")}{row("energyStorage", "Battery level meter")}</details>}
        {key === "fireWater" && <details className="source-details"><summary>Separate fire and water inputs (optional)</summary>{row("fire", "Fire input")}{row("water", "Water input")}</details>}
      </div>)}
    {floors.map((floor) => {
      const visible = props.house.rooms.filter((room) => (room.floorLabel ?? "Floor unknown") === floor &&
        (!issuesOnly || issue(`climate:${room.id}`) || props.resolution[`temperature:${room.id}`]?.status === "broken"));
      if (!visible.length) return null;
      return <div key={floor} className="source-floor"><h3>{floor}</h3>{visible.map((room) =>
        <details key={room.id} className="source-room">
          <summary><strong>{room.label ?? room.id}</strong> · {(() => {
            const resolved = props.resolution[`climate:${room.id}`];
            const control = byId.get(resolved?.sourceIds[0] ?? "");
            const sensor = byId.get(props.resolution[`temperature:${room.id}`]?.sourceIds[0] ?? "");
            return `${control?.name ?? "No controller"} (${resolved?.status ?? "missing"})${sensor ? ` · sensor: ${sensor.name ?? sensor.id}` : ""}`;
          })()}</summary>
          {row(`climate:${room.id}`, "Room controller")}
          <details className="source-details"><summary>Separate temperature sensor (optional override)</summary>{row(`temperature:${room.id}`, "Temperature sensor")}</details>
        </details>)}</div>;
    })}
    <details className="source-details"><summary>Exclude controls from light counts</summary>
      <p className="muted small">Exclude switches used for functions other than lighting.</p>
      {props.controls.filter((control) => control.type === "Switch" || control.type === "LightControllerV2").map((control) =>
        <label className="light-exclusion" key={control.id}>
          <input type="checkbox" checked={props.lightExclusions.includes(control.id)} onChange={(event) => {
            const ids = event.target.checked ? [...props.lightExclusions, control.id] : props.lightExclusions.filter((id) => id !== control.id);
            void props.onExclude(ids).catch(props.onError);
          }} /> {control.name ?? control.id} · {roomName(control)} · {control.type}
        </label>)}
    </details>
    {editing && <div className="picker-backdrop" onClick={() => setEditing("")}>
      <div className="source-picker" role="dialog" aria-modal="true" aria-label="Choose telemetry source" onClick={(event) => event.stopPropagation()}>
        <div className="section-title"><h3>Choose source</h3><button className="text-button" onClick={() => setEditing("")}>Close</button></div>
        <input autoFocus aria-label="Search sources" placeholder="Search name, room, type or ID" value={query} onChange={(event) => setQuery(event.target.value)} />
        <button className="picker-option" onClick={() => choose("")}>Automatic / no explicit choice</button>
        {options.map((control) => <button className="picker-option" key={control.id} onClick={() => choose(control.id)}>
          <strong>{control.name ?? control.id}</strong><small>{roomName(control)} · {control.type ?? "Unknown"} · {control.id}</small>
        </button>)}
        {!options.length && <p className="muted small">No compatible sources found.</p>}
      </div>
    </div>}
  </section>;
}
