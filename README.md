# HouseViewer Loxone bridge

A LoxBerry plugin harness for viewing an `ArchitecturalHouse`, reconciling its
rooms with Loxone rooms, and showing room-assigned controls. The actual
HouseViewer renderer is bundled from a locally built package sourced from the
private `vite-houseplan` repository; it does not need to be published to npm.
The plugin can replace the house JSON after validation and keeps a backup of
the previous model.

## Run locally

Requirements: Node.js `24.11.0` and npm 11 (the lockfile is committed).

```sh
npm ci
npm run dev:demo
```

Open the setup interface at <http://localhost:5173>. The API is at
<http://localhost:5180> and the loopback-only simulated bridge is at
<http://localhost:5181>. The demo uses a local owner identity, pairs the
simulator with a short-lived single-use code, imports the sample inventories,
and deliberately presents an ambiguous bathroom and shared living/dining zone.
Choose a match and the room's assigned controls appear automatically. Use the
simulator switch to update a light while the room is open. Decisions and demo
installation state persist under `data/` across restarts.

Sample architectural models are in `fixtures/house.json` and
`fixtures/house-revised.json`; the Loxone structure sample is
`fixtures/loxone-structure.json`. The house fixtures use the current
`ArchitecturalHouse` room/level fields documented in
[`docs/houseviewer-integration.md`](docs/houseviewer-integration.md).

Other useful commands:

```sh
npm test
npm run typecheck
npm run build
```

## Real Miniserver and deployment status

`apps/bridge` includes the shared simulator/structure-file inventory adapter.
The first version does not claim to implement or validate Gen 1 authentication,
Miniserver WebSocket/live transport, or physical hardware operation. Do not
enter real credentials in the demo. A real Miniserver cannot be connected to
with this version; `LOXONE_STRUCTURE_FILE` only parses a local structure file
and does not authenticate to or communicate with a Miniserver. The necessary
hardware gate and verification checklist are in
[`docs/hardware-verification.md`](docs/hardware-verification.md).
The current demo identity is loopback-only; production authentication is
deliberately rejected until the HouseViewer owner/project/share authorization
contract is verified.

The JSON persistence store is for a single gateway instance and is not a
multi-instance database. Mount `/data` as durable storage when containerizing;
an Azure Container Apps writable layer is not durable. No Azure deployment is
configured by this repository.

See [`docs/setup.md`](docs/setup.md) for the architecture and exact development
flow.

To package the viewer harness for LoxBerry 4.x, see
[`docs/loxberry-plugin.md`](docs/loxberry-plugin.md). The plugin is still
simulator-only; it does not connect to a real Miniserver.
