// Builds the app of this computer's system. The runtime (Node, Postgres and the server) goes in
// after Tauri has put the window together: the server brings links between its packages, and Tauri
// would copy what they point at instead of the links.
//
//   node scripts/prepare-runtime.mjs && node scripts/build-app.mjs --version 0.1.0
//
// Without `--version` it is 0.0.0: older than any that is handed out, so it updates to the last one.
// `--config <file>` adds to `tauri.conf.json`: it is for trying the updates with another key and address.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const HERE = dirname(dirname(fileURLToPath(import.meta.url)));
const TAURI = join(HERE, "src-tauri");
const runtime = join(TAURI, "runtime");
const run = (command, args) => execFileSync(command, args, { cwd: HERE, stdio: "inherit" });

if (process.platform !== "darwin") throw new Error("For now only the Mac app is built");
if (!existsSync(join(runtime, "main.mjs")))
  throw new Error("Run scripts/prepare-runtime.mjs first");

const { values } = parseArgs({
  options: { version: { type: "string", default: "0.0.0" }, config: { type: "string" } },
});
const version = JSON.stringify({ version: values.version });
run("npx", [
  ...["tauri", "build", "--bundles", "app", "--config", version],
  ...(values.config ? ["--config", values.config] : []),
]);
const app = join(TAURI, "target", "release", "bundle", "macos", "Mixto Lab.app");
run("ditto", [runtime, join(app, "Contents", "Resources", "runtime")]);
// A signature of this computer: enough to open it here. Handing it out takes a real one.
run("codesign", ["--force", "--sign", "-", app]);
run("codesign", ["--verify", "--strict", app]);
console.log(app);
