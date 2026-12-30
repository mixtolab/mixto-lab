// Packs the app that `build-app.mjs` left as an update: the package, its signature and `latest.json`, which
// is where the apps that are already installed read that there is a newer version.
//
//   TAURI_SIGNING_PRIVATE_KEY=… node scripts/pack-update.mjs --version 0.1.0
//
// `--from <address>` is where the package will be downloaded from: by default, the release of that version.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { newsOf } from "./news.mjs";

const HERE = dirname(dirname(fileURLToPath(import.meta.url)));
const RELEASE = join(HERE, "src-tauri", "target", "release");
const bundle = join(RELEASE, "bundle", "macos");
const target = join(RELEASE, "update");

const { values } = parseArgs({
  options: { version: { type: "string" }, from: { type: "string" } },
});
const { version } = values;
if (!version) throw new Error("--version is missing");
if (process.platform !== "darwin") throw new Error("For now only the Mac app is packed");
const news = newsOf(version);
const from =
  values.from ?? `https://github.com/mixtolab/mixto-lab/releases/download/desktop-v${version}`;
const run = (command, args, options = {}) =>
  execFileSync(command, args, { cwd: HERE, encoding: "utf8", ...options });

// The signature is made for this version: the app inside has to be that one.
const plist = join(bundle, "Mixto Lab.app", "Contents", "Info.plist");
const built = run("plutil", ["-extract", "CFBundleShortVersionString", "raw", plist]).trim();
if (built !== version) throw new Error(`The app that is built is ${built}, not ${version}`);

rmSync(target, { recursive: true, force: true });
mkdirSync(target, { recursive: true });
const platform = `darwin-${process.arch === "arm64" ? "aarch64" : "x86_64"}`;
const name = `mixto-lab-desktop_${version}_${platform}.app.tar.gz`;
const file = join(target, name);
// What macOS notes next to each file is of this computer, and travels as stray files.
run("tar", ["--no-mac-metadata", "--no-xattrs", "-czf", file, "-C", bundle, "Mixto Lab.app"], {
  env: { ...process.env, COPYFILE_DISABLE: "1" },
});
run("npx", ["tauri", "signer", "sign", "--app-version", version, file]);
const latest = {
  version,
  pub_date: new Date().toISOString(),
  news,
  platforms: {
    [platform]: { url: `${from}/${name}`, signature: readFileSync(`${file}.sig`, "utf8") },
  },
};
writeFileSync(join(target, "latest.json"), `${JSON.stringify(latest, null, 2)}\n`);
console.log(target);
