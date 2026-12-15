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

The LoxBerry package includes an experimental read-only Gen 1 bridge using the
Miniserver configured in LoxBerry. It has not been verified on physical
hardware. The separate `dev:demo` remains a simulator. See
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
[`docs/loxberry-plugin.md`](docs/loxberry-plugin.md).
