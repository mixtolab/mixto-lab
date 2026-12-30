// What it takes for another Mac to open the app: Apple's signature on everything that runs inside, and
// Apple's check of the result (notarizing).
//
//   MAC_SIGNING_IDENTITY   "Developer ID Application: …", as it is in the keychain
//   MAC_NOTARY_KEY_FILE    the .p8 file of a key of App Store Connect
//   MAC_NOTARY_KEY_ID      the id of that key
//   MAC_NOTARY_ISSUER      who issued it
//
// They do not have the names Tauri knows (`APPLE_…`) on purpose: with those it signs and sends the app on
// its own, before the runtime is inside.
import { execFileSync } from "node:child_process";
import { closeSync, mkdtempSync, openSync, readdirSync, readSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(dirname(fileURLToPath(import.meta.url)));
/** Node compiles while it runs, and macOS only lets a signed program do it if its signature says so. */
const NODE_ENTITLEMENTS = join(HERE, "src-tauri", "node.entitlements.plist");
const NODE = join("Contents", "Resources", "runtime", "node", "bin", "node");

const NAMES = [
  "MAC_SIGNING_IDENTITY",
  "MAC_NOTARY_KEY_FILE",
  "MAC_NOTARY_KEY_ID",
  "MAC_NOTARY_ISSUER",
];

/** The four values, or `null` with none of them. Half of them is a mistake, and it is said. */
export function appleAccount(env = process.env) {
  const missing = NAMES.filter((name) => !env[name]);
  if (missing.length === NAMES.length) return null;
  if (missing.length > 0) throw new Error(`To sign for other Macs, set ${missing.join(", ")}`);
  const [identity, keyFile, keyId, issuer] = NAMES.map((name) => env[name]);
  return { identity, keyFile, keyId, issuer };
}

/** The first four bytes of a program or a library: for one processor, or for several. */
const MACH_O = new Set(["cffaedfe", "cefaedfe", "cafebabe", "cafebabf"]);
function isMachO(file) {
  const start = Buffer.alloc(4);
  const open = openSync(file, "r");
  try {
    return readSync(open, start, 0, 4, 0) === 4 && MACH_O.has(start.toString("hex"));
  } finally {
    closeSync(open);
  }
}

/**
 * Every program and library of a folder, whatever its name or its permissions, with the deepest first.
 * Links are not followed: what they point at is signed where it is. (`readdirSync` with `recursive` does.)
 */
export function machOFiles(folder) {
  const found = [];
  const look = (inside) => {
    for (const entry of readdirSync(inside, { withFileTypes: true })) {
      const path = join(inside, entry.name);
      if (entry.isDirectory()) look(path);
      else if (entry.isFile() && isMachO(path)) found.push(path);
    }
  };
  look(folder);
  return found.sort((a, b) => b.split(sep).length - a.split(sep).length || a.localeCompare(b));
}

const run = (command, args, options = {}) =>
  execFileSync(command, args, { encoding: "utf8", maxBuffer: 1e8, ...options });

/** Signs from the inside out: the signature of the app covers those of what it carries. */
export function signApp(app, { identity }, execute = run) {
  const sign = (file, ...more) =>
    execute("codesign", [
      ...["--force", "--options", "runtime", "--timestamp"],
      ...["--sign", identity, ...more, file],
    ]);
  const executable = execute("plutil", [
    ...["-extract", "CFBundleExecutable", "raw"],
    join(app, "Contents", "Info.plist"),
  ]).trim();
  const files = machOFiles(app);
  for (const file of files) {
    const place = relative(app, file);
    // The program of the window is signed with the app.
    if (place === join("Contents", "MacOS", executable)) continue;
    sign(file, ...(place === NODE ? ["--entitlements", NODE_ENTITLEMENTS] : []));
  }
  sign(app);
  execute("codesign", ["--verify", "--deep", "--strict", app]);
  console.log(`Signed ${files.length} programs and libraries of ${app}`);
}

export function signFile(file, { identity }) {
  run("codesign", ["--force", "--timestamp", "--sign", identity, file]);
}

/**
 * Sends an app or a disk image to Apple, waits for the answer and attaches it, so that it opens without a
 * connection too. If Apple refuses it, the error carries its reasons, file by file.
 */
export function notarize(path, { keyFile, keyId, issuer }, execute = run) {
  const key = ["--key", keyFile, "--key-id", keyId, "--issuer", issuer];
  const folder = mkdtempSync(join(tmpdir(), "mixto-notarize-"));
  try {
    let sent = path;
    if (path.endsWith(".app")) {
      sent = join(folder, "app.zip");
      execute("ditto", ["-c", "-k", "--keepParent", path, sent]);
    }
    const answer = JSON.parse(
      execute("xcrun", [
        ...["notarytool", "submit", sent, ...key],
        ...["--wait", "--timeout", "30m", "--output-format", "json"],
      ]),
    );
    if (answer.status !== "Accepted") {
      const reasons = execute("xcrun", ["notarytool", "log", answer.id, ...key]);
      throw new Error(`Apple answered "${answer.status}" for ${path}\n${reasons}`);
    }
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
  execute("xcrun", ["stapler", "staple", path]);
}
