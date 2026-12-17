# Read-only Loxone telemetry

The bridge publishes the complete structure and separate UUID-keyed events;
the gateway maps only confirmed or unambiguous room bindings to the viewer.
Sources may be selected in Connector when automatic selection is ambiguous.

| Block type | State | Interpretation |
| --- | --- | --- |
| IRoomController, IRoomControllerV2 | tempActual | Measured temperature, °C (°F converted when specified in format) |
| IRoomController, IRoomControllerV2 | tempTarget | Current target temperature, °C (not comfortTemperature) |
| IRoomControllerV2 | activeMode | 0 economy, 1 comfort, 2 building protection, 3 manual, 4 off |
| ClimateController, ClimateControllerUS | controls (text JSON) + IRoomControllerV2 uuidAction | Per-room demand: `1` heating, `-1` cooling, `0` no demand. The room UUID is matched exactly; duplicate or invalid entries are unknown. |
| IRoomController (legacy) | mode | `0` no active heating/cooling period, `1` currently heating, `2` currently cooling |
| InfoOnlyAnalog | value | Temperature only when explicitly selected as a sensor |
| Switch | active | Read-only light or explicitly selected irrigation/fire/water input, 0/1 |
| Intercom, IntercomV2 | bell | 0 idle, 1 ringing; historic call timestamps are ignored |
| Irrigation | currentZone, zones | -1 off, 0–8 active; zone name from zones text JSON when available |
| InfoOnlyDigital | active | Explicitly selected irrigation input, 0 off / 1 active |
| EnergyFlowMonitor (EFM) | Gpwr, Ppwr, Spwr, Cpwr | Grid, production, storage and consumption power. Convert W or kW from `details.actualFormat` to W; unknown units stay unknown. Grid positive is import; storage positive is discharge. |
| Alarm | level, armed | Positive level means alarm; level 0 and armed 0/1 mean disarmed/armed |
| SmokeAlarm | level, alarmCause | Positive alarm or cause takes precedence; cause bits 1/2 mean fire/water. Normal requires both zero. |

The viewer's operation indicator reflects a documented room-controller
heating/cooling request, not proof that a valve, pump, or heat source is
physically active. Accordingly `active` stays unknown and `demandPct` stays
unknown: the per-room ClimateController value is an enum, not a percentage.
No schedule is projected because these states do not identify a confirmed
weekly daytimer schedule for that room. Unknown or ambiguous sources remain
unknown.
The state table is reset when the bridge reconnects; disconnected cached
readings are not reported as current.

State meanings follow Loxone's [Structure File documentation](https://www.loxone.com/enen/wp-content/uploads/sites/3/2016/10/0803_StructureFile.pdf):
the IRoomController V2 state table documents `tempActual`, `tempTarget`,
`activeMode`, and `uuidAction`, and the ClimateController state table defines
the `controls` demand enum. V2 is available from Miniserver 10.0; individual
states depend on firmware and configuration.
The [Energy Flow Monitor structure](https://github.com/lubosstrejcek/loxone-docs-md/blob/main/structure-file/controls/energyflowmonitor.md)
describes the actual format and node directions; Loxone's
[energy monitor documentation](https://www.loxone.com/dede/kb/energie-monitor/)
defines positive grid as import and positive storage as discharge.
