# LoxBerry plugin package

## Scope and requirements

This is a LoxBerry 4.x package with the HouseViewer renderer and the existing
simulator demo. It does not connect to a real Loxone Miniserver or make the
LoxBerry a production bridge.
The plugin page and its narrow API proxy live under LoxBerry's authenticated
`htmlauth` tree. The gateway and simulator bind only to `127.0.0.1`; no new LAN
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

The renderer is installed from `vendor/ive-houseviewer-0.1.0.tgz`, a package
built from the private `vite-houseplan` checkout. It is not downloaded from
public npm during plugin builds. To refresh the bundled renderer, build and
pack it from the private source checkout, replace the tarball in `vendor/`, and
run `npm install ./vendor/ive-houseviewer-0.1.0.tgz` in this repository before
building the plugin.

The result is `dist/houseviewer-loxone-0.1.0.zip`. Upload it in the LoxBerry
Plugin Management page. Open **HouseViewer Loxone** from the plugin menu to
view the current house model or upload a validated replacement JSON. The
previous model is backed up before replacement. **Connect Loxone** currently
pairs only the simulated bridge. Do not enter Miniserver credentials or treat
this package as live home control.

The LoxBerry page proxies only the fixed demo API routes to loopback services;
it does not forward arbitrary URLs or commands. The simulator starts after
installation and at boot. Its JSON persistence remains in the plugin data
directory across plugin updates.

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
its data directory, including simulator decisions and the downloaded Node
runtime.

## Validation boundary

CI checks the archive layout, bundles the UI and both Node services for Node.js
22 compatibility, and runs the existing test suite. The ARMv7 runtime mapping
uses the official Node.js 22.24.0 Linux ARMv7 archive and checksum. The package
has not yet been installed on physical LoxBerry hardware. Real Gen 1
authentication, structure-file transport, and live controls remain
unimplemented; see [the hardware checklist](hardware-verification.md).
