# Read-only Loxone telemetry

The bridge publishes the complete structure and separate UUID-keyed events;
the gateway maps only confirmed or unambiguous room bindings to the viewer.
Sources may be selected in Connector when automatic selection is ambiguous.

| Block type | State | Interpretation |
| --- | --- | --- |
| IRoomController, IRoomControllerV2 | tempActual | Measured temperature, °C (°F converted when specified in format) |
| IRoomController, IRoomControllerV2 | tempTarget | Current target temperature, °C (not comfortTemperature) |
| IRoomControllerV2 | activeMode | 0 economy, 1 comfort, 2 building protection, 3 manual, 4 off |
| InfoOnlyAnalog | value | Temperature only when explicitly selected as a sensor |
| Switch | active | Read-only light or explicitly selected irrigation/fire/water input, 0/1 |
| Intercom, IntercomV2 | bell | 0 idle, 1 ringing; historic call timestamps are ignored |
| Irrigation | currentZone, zones | -1 off, 0–8 active; zone name from zones text JSON when available |
| Alarm | level, armed | Positive level means alarm; level 0 and armed 0/1 mean disarmed/armed |
| SmokeAlarm | level, alarmCause | Positive alarm or cause takes precedence; cause bits 1/2 mean fire/water. Normal requires both zero. |

Unknown or ambiguous sources remain unknown. Controller mode does not prove
active heating or cooling, and no inferred demand or schedule is reported.
The state table is reset when the bridge reconnects; disconnected cached
readings are not reported as current.

State meanings follow Loxone's [Structure File documentation](https://www.loxone.com/enen/wp-content/uploads/sites/3/2016/10/0803_StructureFile.pdf).
V2 is available from Miniserver 10.0; individual states depend on firmware and configuration.
