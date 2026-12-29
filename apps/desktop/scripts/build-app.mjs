// Builds the app of this computer's system. The runtime (Node, Postgres and the server) goes in
// after Tauri has put the window together: the server brings links between its packages, and Tauri
// would copy what they point at instead of the links.
//
//   node scripts/prepare-runtime.mjs && node scripts/build-app.mjs
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(dirname(fileURLToPath(import.meta.url)));
const TAURI = join(HERE, "src-tauri");
const runtime = join(TAURI, "runtime");
const run = (command, args) => execFileSync(command, args, { cwd: HERE, stdio: "inherit" });

if (process.platform !== "darwin") throw new Error("For now only the Mac app is built");
if (!existsSync(join(runtime, "main.mjs")))
  throw new Error("Run scripts/prepare-runtime.mjs first");

run("npx", ["tauri", "build", "--bundles", "app"]);
const app = join(TAURI, "target", "release", "bundle", "macos", "Mixto Lab.app");
run("ditto", [runtime, join(app, "Contents", "Resources", "runtime")]);
// A signature of this computer: enough to open it here. Handing it out takes a real one.
run("codesign", ["--force", "--sign", "-", app]);
run("codesign", ["--verify", "--strict", app]);
console.log(app);
