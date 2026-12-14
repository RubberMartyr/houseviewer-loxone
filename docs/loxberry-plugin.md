# LoxBerry plugin package

## Scope and requirements

This is a LoxBerry 4.x package for the existing simulator demo. It does not
connect to a real Loxone Miniserver or make the LoxBerry a production bridge.
The plugin page and its narrow API proxy live under LoxBerry's authenticated
`htmlauth` tree. The gateway and simulator bind only to `127.0.0.1`; no new LAN
ports are opened.

The package supports LoxBerry 4.0.0 or later on 64-bit ARM (`aarch64`) and
`x86_64`. During installation it downloads the pinned Node.js 24.11.0 binary
from `nodejs.org` and verifies it against the release SHA-256 manifest. The
device needs outbound HTTPS access for the initial install. That runtime and
the fixture decision state are stored in the plugin's persistent data
directory, so routine plugin updates do not download Node again.

## Build and install

From the repository root:

```sh
npm ci
npm run build:loxberry
```

The result is `dist/houseviewer-loxone-0.1.0.zip`. Upload it in the LoxBerry
Plugin Management page. After install, open **HouseViewer Loxone** from the
plugin menu and use **Connect Loxone** → **Pair simulated bridge**. All data is
synthetic. Do not enter Miniserver credentials or treat this package as live
home control.

The LoxBerry page proxies only the fixed demo API routes to loopback services;
it does not forward arbitrary URLs or commands. The simulator starts after
installation and at boot. Its JSON persistence remains in the plugin data
directory across plugin updates.

## Updates

The plugin declares LoxBerry automatic updates and checks the latest GitHub
Release for `release.cfg`. After this workflow is merged to `main`, select
`main` in **Actions → LoxBerry plugin release → Run workflow**. Enter a SemVer
version without a `v` prefix (for example `0.1.0`). The workflow checks out
`main`, runs tests, builds the plugin, then creates a GitHub Release with the
ZIP and updater manifest. The direct install URL for version `0.1.0` is
`https://github.com/RubberMartyr/houseviewer-loxone/releases/download/0.1.0/houseviewer-loxone-0.1.0.zip`.
LoxBerry can use that URL for installation and the manifest for later updates.

The workflow runs only when manually requested. It does not upload or retain
GitHub Actions artifacts; the ZIP and `release.cfg` are stored as the GitHub
Release assets needed for URL installation and updates.

`npm run build:loxberry` can also build a package locally. A local package
shares the version in the root `package.json`; a release build sets
`LOXBERRY_PLUGIN_VERSION` to the release tag. The plugin manager stops and
restarts the local services during updates. Uninstalling the plugin removes
its data directory, including simulator decisions and the downloaded Node
runtime.

## Validation boundary

CI checks the archive layout, bundles the UI and both Node services, and runs
the existing test suite. No LoxBerry installation or physical Miniserver was
available for testing this plugin lifecycle. The archive is therefore a
packaging preview, not a claim of installation verification on hardware. Real
Gen 1 authentication, structure-file transport, and live controls remain
unimplemented; see [the hardware checklist](hardware-verification.md).
