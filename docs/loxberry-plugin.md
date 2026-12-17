# LoxBerry plugin package

## Scope and requirements

This LoxBerry 4.x package includes the HouseViewer renderer and an experimental
read-only Miniserver Gen 1 bridge. It has not been tested on physical hardware.
The plugin page and its narrow API proxy live under LoxBerry's authenticated
`htmlauth` tree. The gateway and bridge bind only to `127.0.0.1`; no new LAN
ports are opened.

The package supports LoxBerry 4.0.0 or later on 32-bit ARMv7 (`armv7l`),
64-bit ARM (`aarch64`), and `x86_64`. On ARMv7 it downloads Node.js 22.24.0;
on 64-bit ARM and x86_64 it downloads Node.js 24.11.0. Each official
`nodejs.org` archive is checked against its release SHA-256 manifest. The
device needs outbound HTTPS access for the initial install. That runtime and
the fixture decision state are stored in the plugin's persistent data
directory, so routine plugin updates do not download Node again.

## Build and install

From the repository root:

```sh
npm ci
npm run build:loxberry
```

The renderer is installed from the versioned tarball in `vendor/`, built from
the private `vite-houseplan` checkout. It is not downloaded from public npm
during plugin builds. See `docs/houseviewer-integration.md` for the pinned
revision and update procedure.

The result is `dist/houseviewer-loxone-0.1.0.zip`. Upload it in the LoxBerry
Plugin Management page. Open **HouseViewer Loxone** from the plugin menu to
view the current house model. Choose **Connector** to upload a validated replacement JSON
or manage the Miniserver, and **Back to Viewer** to return. The
previous model is backed up before replacement. Models with a level footprint
but no rooms can be viewed; room matching requires a model containing rooms.
Existing room decisions are retained for review when rooms are missing.
The **Hide Loxone rooms without controls** checkbox is enabled by default and
hides empty Loxone rooms and their matches and review questions without deleting
them. Architectural rooms remain available as matching targets. Room names and
Loxone descriptions can help distinguish floors; related or ambiguous names are
suggested for confirmation. Existing confirmed and automatic mappings remain
preserved.

**Export mapping (JSON)** in the Connector includes every HouseViewer room and
every Loxone room and control visible to the plugin, including empty rooms and
unassigned controls. It includes automatic and confirmed matches, review
candidates, unmatched rooms, explicit source selections, and the control IDs
offered for each telemetry source. These options are type-compatible choices,
not proof that a control supplies a particular measurement. The export can
contain sensitive household names and identifiers; it does not contain tokens
or credentials. The separate house model and live values are not included.

**Import mapping (JSON)** replaces the saved manual decisions, automatic
bindings, and explicit telemetry selections after validating their IDs against
the current house and Miniserver. The inventories, matching results and
telemetry options in the file are informational: change `decisions`,
`automaticMappings` or `telemetrySources` to change the imported selections.
Skipped entries are reported; older version 1 exports remain supported.
Automatic matches and suggestions are recalculated after import. Keep a backup
before importing.

Configure the Miniserver and a least-privilege visualization account in
LoxBerry's Miniserver settings. In the plugin, select **Connect Loxone**,
provide its LoxBerry Miniserver number and, when not already configured in
LoxBerry's CloudDNS settings, its 12-character serial number, and
select **Connect configured Miniserver**. The serial pins the intended
device certificate; do not enter a password in the plugin. The plugin obtains
credentials from the LoxBerry SDK, stores its tokens locally with file mode
0600, and never sends control commands. Connection errors appear in the plugin.
The bridge refreshes its Miniserver token before expiry and, when a stored
expiry has passed or the server explicitly rejects an encrypted token login,
obtains a new one using the LoxBerry credentials. A rejected password or an
ambiguous unencrypted authentication error stops retries to avoid lockouts;
check the LoxBerry credentials and bridge log before reconnecting. Certificate
and serial verification remain mandatory on every connection.

The bridge retains the complete structure and received state tables permitted
to the configured account. **Download Miniserver data** exports them locally;
the export can contain sensitive household information. The Miniserver only
publishes states exposed in its visualization. Gen 1 does not support TLS:
authentication is encrypted, but structure and state traffic is not. Use a
trusted local network and do not expose the Miniserver to the internet.

The LoxBerry page proxies only fixed API routes to loopback services;
it does not forward arbitrary URLs or commands. The bridge starts after
installation and at boot. Its JSON persistence remains in the plugin data
directory across plugin updates.
The upgrade scripts stop the services and preserve the gateway and bridge
state before LoxBerry purges the plugin directory, then restore them before
starting. A temporarily unavailable Miniserver is retried using the saved
serial and credentials. If an earlier update already deleted those files, they
cannot be reconstructed and the house and pairing must be restored separately.

## Updates

The plugin declares LoxBerry automatic updates and checks the latest GitHub
Release for `release.cfg`. After this workflow is merged to `main`, select
`main` in **Actions → LoxBerry plugin release → Run workflow**. Enter a SemVer
version without a `v` prefix (for example `0.1.1`). The workflow checks out
`main`, runs tests, builds the plugin, then creates a GitHub Release with the
ZIP and updater manifest. The release asset URL follows this format:
`https://github.com/RubberMartyr/houseviewer-loxone/releases/download/<version>/houseviewer-loxone-<version>.zip`.
This plugin repository is public, so the ZIP and updater manifest are
anonymously downloadable after a release. The compiled viewer bundle is
included in that ZIP; the `vite-houseplan` source repository remains private.

The workflow runs only when manually requested. It does not upload or retain
GitHub Actions artifacts; the ZIP and `release.cfg` are stored as the GitHub
Release assets needed for URL installation and updates.

`npm run build:loxberry` can also build a package locally. A local package
shares the version in the root `package.json`; a release build sets
`LOXBERRY_PLUGIN_VERSION` to the release tag. The plugin manager stops and
restarts the local services during updates. Uninstalling the plugin removes
its data directory, including decisions, tokens and the downloaded Node
runtime.

## Validation boundary

CI checks the archive layout, bundles the UI and both Node services for Node.js
22 compatibility, and runs the existing test suite. The ARMv7 runtime mapping
uses the official Node.js 22.24.0 Linux ARMv7 archive and checksum. The package
has not yet been installed or validated on physical LoxBerry or Gen 1 hardware.
Control commands are intentionally disabled; see
[the hardware checklist](hardware-verification.md).
