// Packs the app that `build-app.mjs` left as what a person downloads the first time: a disk image with the app
// and, next to it, the folder to drag it to.
//
//   node scripts/pack-dmg.mjs
//
// Without the account of Apple (`apple.mjs`) it makes it all the same, to try it on this computer.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { appleAccount, notarize, signFile } from "./apple.mjs";

const RELEASE = join(
  dirname(dirname(fileURLToPath(import.meta.url))),
  ...["src-tauri", "target", "release"],
);
const { values } = parseArgs({
  options: {
    app: { type: "string", default: join(RELEASE, "bundle", "macos", "Mixto Lab.app") },
    to: { type: "string", default: join(RELEASE, "dmg") },
  },
});
if (process.platform !== "darwin") throw new Error("For now only the Mac app is packed");
const run = (command, args) => execFileSync(command, args, { stdio: "inherit" });

const account = appleAccount();
// Its name has no version: the page of the project always links to the same address.
const file = join(values.to, `mixto-lab-mac-${process.arch}.dmg`);
mkdirSync(values.to, { recursive: true });
const folder = mkdtempSync(join(tmpdir(), "mixto-dmg-"));
try {
  run("ditto", [values.app, join(folder, "Mixto Lab.app")]);
  symlinkSync("/Applications", join(folder, "Applications"));
  run("hdiutil", [
    ...["create", "-volname", "Mixto Lab", "-srcfolder", folder],
    ...["-fs", "HFS+", "-format", "UDZO", "-ov", file],
  ]);
} finally {
  rmSync(folder, { recursive: true, force: true });
}
if (account) {
  signFile(file, account);
  notarize(file, account);
} else console.warn("Without Apple's signature: other Macs will not open it");
console.log(file);
