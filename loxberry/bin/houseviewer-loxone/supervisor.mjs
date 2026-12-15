import { spawn } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const appRoot = dirname(fileURLToPath(import.meta.url));
const services = [
  { name: "gateway", entry: resolve(appRoot, "apps/gateway/src/server.mjs") },
  { name: "bridge", entry: resolve(appRoot, `apps/bridge/src/${process.env.BRIDGE_MODE === "miniserver" ? "live-server" : "server"}.mjs`) },
];
let stopping = false;
const children = new Set();
const retries = new Map(services.map(({ name }) => [name, 0]));

function launch(service) {
  if (stopping) return;
  console.log(`[${service.name}] starting`);
  const child = spawn(process.execPath, [service.entry], {
    cwd: appRoot,
    env: process.env,
    stdio: "inherit",
  });
  children.add(child);
  child.on("error", (error) => console.error(`[${service.name}] process error: ${error.message}`));
  child.on("exit", (code, signal) => {
    children.delete(child);
    if (stopping) return;
    const attempt = (retries.get(service.name) ?? 0) + 1;
    retries.set(service.name, attempt);
    const delay = Math.min(30_000, 500 * 2 ** Math.min(attempt - 1, 6));
    console.error(`[${service.name}] exited (${signal ?? code}); restarting in ${delay}ms`);
    setTimeout(() => launch(service), delay);
  });
}

for (const service of services) launch(service);

function stop() {
  if (stopping) return;
  stopping = true;
  for (const child of children) child.kill("SIGTERM");
  setTimeout(() => process.exit(1), 10_000).unref();
}

process.once("SIGTERM", stop);
process.once("SIGINT", stop);
