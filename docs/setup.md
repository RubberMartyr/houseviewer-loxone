# Development setup and behavior

## Requirements and commands

- Node.js `24.11.0` (`.nvmrc`, `.node-version`, CI and Docker base image).
- npm 11.

```sh
npm ci
npm run dev:demo
```

Open `http://localhost:5173`; local API URLs are `http://127.0.0.1:5180`
(gateway) and `http://127.0.0.1:5181` (simulated bridge). The three services
run under `concurrently`, so Ctrl+C stops them on Windows and Linux.
The React setup surface is exported as `LoxoneSetup` from
`@houseviewer/setup`. A host can pass `projectId`, `gatewayUrl`, optional
`bridgeUrl`, and authenticated `requestHeaders`; omitting props selects the
standalone fixture/demo identity. Production use remains disabled until the
host authorization contract has been verified.

For a loopback-only container demo, with Docker available:

```sh
docker compose up --build
```

Compose binds the setup port to `127.0.0.1` and keeps the gateway/bridge on
container loopback behind the setup server's local proxy. The bind-mounted
`./data` directory persists demo state. Do not change the port binding to a
public/LAN address; the demo identity is intentionally not production auth.

```sh
npm test
npm run typecheck
npm run build
```

## First-run journey

1. Select **Connect Loxone** in the local setup interface. The gateway issues a
   single-use pairing code scoped to `DEMO_PROJECT_ID`, expiring in five
   minutes.
2. Select **Pair simulated bridge**. The simulator consumes that code, reads
   `fixtures/loxone-structure.json`, extracts the room/control inventory and
   reports it to the gateway.
3. Unique `Keuken` and `Living`/`Woonkamer` matches appear automatically.
   `Badkamer` on two floors and the shared `Leefruimte` zone remain review
   questions. Choose one bathroom and, if desired, multiple house rooms for
   the shared zone. **Leave unlinked** is a persisted answer.
4. Select a linked architectural room. Its assigned controls and current
   temperature/switch state appear without mapping individual controls.
   **Simulator wall switch** updates the open room; **Set on/off** exercises an
   expiring desired-state command.
5. **Load changed house revision** removes the old living-room identity and
   splits its geometry. A previous confirmation targeting the removed ID
   returns to review; decisions for unchanged IDs remain.
6. Restart `npm run dev:demo`; mapping decisions, house revision, bridge pairing
   and simulator state are under ignored `data/`.

The demo explicitly uses a local owner identity, not HouseViewer auth. It is
restricted to loopback and rejects production mode. Missing or foreign project
identities cannot read snapshot state; live reads, setup and operations are
separate demo roles in the gateway.

## Persistence and deployment limits

The gateway uses an atomic JSON file store, intended for a single local
instance. It is not a distributed database and does not coordinate concurrent
gateway processes. Mount a durable persistent volume at `/data` before any
container deployment. Azure Container Apps' writable layer is not durable, and
scaling this JSON-store service beyond one instance is unsupported. Production
deployment is disabled pending a verified HouseViewer identity contract,
secure bridge authentication/transport and durable-store choice.

Never commit `.env`, bridge-token files, private architectural JSON, real
`LoxAPP3.json` files, inventories or data directories. `.env.example` contains
only safe development defaults. Miniserver credentials do not belong on the
gateway.

## Structure adapter boundary

`apps/bridge/src/loxone.ts` exports `structureToInventory` and
`StructureFileAdapter`. The demo fixture follows a keyed `rooms`/`controls`
structure with stable UUID keys, `room`, `type`, `states`, and nested
`subControls`. The adapter retains unknown leaf controls as non-actionable,
keeps roomless controls available for review, walks nested child controls
without duplicating a control parent, and extracts only the small allow-listed
temperature/switch capabilities. Commands are constrained to switch
desired-state operations; no URL or arbitrary Loxone action can be supplied.

The adapter can read a locally configured structure file through
`LOXONE_STRUCTURE_FILE`; this does not implement Miniserver authentication,
download or live state transport. The exact Gen 1 protocol remains gated on
official-documentation review and hardware verification.
