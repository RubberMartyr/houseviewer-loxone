import { cp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { build as buildEsbuild } from "esbuild";
import { unzipSync, zipSync } from "fflate";
import { build as buildVite } from "vite";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const output = resolve(root, "dist/loxberry-plugin");
const packageJson = JSON.parse(await readFile(resolve(root, "package.json"), "utf8"));
const version = process.env.LOXBERRY_PLUGIN_VERSION ?? packageJson.version;
if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u.test(version)) {
  throw new Error(`LoxBerry plugin version must be SemVer without a leading v: ${version}`);
}

await rm(output, { recursive: true, force: true });
await mkdir(output, { recursive: true });
await cp(resolve(root, "loxberry"), output, { recursive: true });

await buildVite({
  configFile: resolve(root, "apps/setup/vite.config.ts"),
  base: "./",
});
await cp(resolve(root, "dist/setup"), resolve(output, "webfrontend/htmlauth"), { recursive: true });
await cp(resolve(root, "fixtures"), resolve(output, "bin/houseviewer-loxone/fixtures"), { recursive: true });
await cp(
  resolve(root, "loxberry/bin/houseviewer-loxone/supervisor.mjs"),
  resolve(output, "bin/houseviewer-loxone/supervisor.mjs"),
);
await mkdir(resolve(output, "bin/houseviewer-loxone/apps/bridge/src"), { recursive: true });
await cp(
  resolve(root, "apps/bridge/src/loxberry-miniserver.pl"),
  resolve(output, "bin/houseviewer-loxone/apps/bridge/src/loxberry-miniserver.pl"),
);

for (const [name, entryPoint] of [
  ["gateway", "apps/gateway/src/server.ts"],
  ["bridge", "apps/bridge/src/server.ts"],
  ["bridge-live", "apps/bridge/src/live-server.ts"],
]) {
  await buildEsbuild({
    absWorkingDir: root,
    entryPoints: [entryPoint],
    outfile: resolve(output, name === "bridge-live"
      ? "bin/houseviewer-loxone/apps/bridge/src/live-server.mjs"
      : `bin/houseviewer-loxone/apps/${name}/src/server.mjs`),
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
  });
}

const pluginConfigPath = resolve(output, "plugin.cfg");
const repository = process.env.GITHUB_REPOSITORY ?? "RubberMartyr/houseviewer-loxone";
const pluginConfig = await readFile(pluginConfigPath, "utf8");
await writeFile(pluginConfigPath, pluginConfig
  .replace(/^VERSION=.*$/mu, `VERSION=${version}`)
  .replace(/^RELEASECFG=.*$/mu, `RELEASECFG=https://github.com/${repository}/releases/latest/download/release.cfg?v=${encodeURIComponent(version)}`));

const archiveName = `houseviewer-loxone-${version}.zip`;
const releaseUrl = `https://github.com/${repository}/releases/download/${version}`;
const releaseConfig = [
  "[AUTOUPDATE]",
  `VERSION=${version}`,
  `ARCHIVEURL=${releaseUrl}/${archiveName}`,
  `INFOURL=https://github.com/${repository}/releases/tag/${version}`,
  "",
].join("\n");
await writeFile(resolve(root, "dist/release.cfg"), releaseConfig);

const executableFiles = new Set([
  "preroot.sh",
  "postinstall.sh",
  "preupgrade.sh",
  "postupgrade.sh",
  "daemon/daemon",
  "uninstall/uninstall.sh",
  "webfrontend/htmlauth/index.cgi",
  "bin/houseviewer-loxone/install-runtime.sh",
  "bin/houseviewer-loxone/start.sh",
  "bin/houseviewer-loxone/stop.sh",
]);
const entries = {};

async function addDirectory(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const absolutePath = join(directory, entry.name);
    if (entry.isDirectory()) {
      await addDirectory(absolutePath);
      continue;
    }
    if (!entry.isFile()) continue;
    const archivePath = relative(output, absolutePath).split(sep).join("/");
    const mode = executableFiles.has(archivePath) ? 0o100755 : 0o100644;
    entries[archivePath] = [
      new Uint8Array(await readFile(absolutePath)),
      { attrs: mode << 16 },
    ];
  }
}

await addDirectory(output);
const archive = zipSync(entries, { level: 9, os: 3 });
const packagedFiles = unzipSync(archive);
for (const requiredFile of [
  "plugin.cfg",
  "webfrontend/htmlauth/index.php",
  "webfrontend/htmlauth/proxy.php",
  "webfrontend/htmlauth/index.html",
  "bin/houseviewer-loxone/supervisor.mjs",
  "bin/houseviewer-loxone/apps/gateway/src/server.mjs",
  "bin/houseviewer-loxone/apps/bridge/src/server.mjs",
  "bin/houseviewer-loxone/apps/bridge/src/live-server.mjs",
  "bin/houseviewer-loxone/apps/bridge/src/loxberry-miniserver.pl",
  "bin/houseviewer-loxone/fixtures/loxone-structure.json",
]) {
  if (!packagedFiles[requiredFile]) throw new Error(`LoxBerry archive is missing ${requiredFile}`);
}
await writeFile(resolve(root, "dist", archiveName), archive);
console.log(`Built LoxBerry plugin package: dist/${archiveName}`);
