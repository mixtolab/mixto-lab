// Leaves in `src-tauri/runtime` everything the desktop app carries inside: Node, Postgres and the
// built server. The versions are those of the server image, and each download is checked against the
// digest written here.
//
//   pnpm --filter @mixto/web build && node scripts/prepare-runtime.mjs
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(dirname(fileURLToPath(import.meta.url)));
const ROOT = join(HERE, "..", "..");
const TARGET = join(HERE, "src-tauri", "runtime");
const CACHE = process.env.MIXTO_DESKTOP_CACHE ?? join(homedir(), ".cache", "mixto-desktop");

const NODE = "24.22.3";
const PIECES = {
  "darwin-arm64": {
    node: {
      url: `https://nodejs.org/dist/v${NODE}/node-v${NODE}-darwin-arm64.tar.xz`,
      digest: ["sha256", "hex", "1d64136c8a43d648d1b3bad10797a4c995b1ca032d2bde8799de43b37f058fe5"],
    },
    postgres: {
      url: "https://registry.npmjs.org/@embedded-postgres/darwin-arm64/-/darwin-arm64-16.16.0-beta.19.tgz",
      digest: [
        "sha512",
        "base64",
        "+GTjq2LGBQxnqcvpudv9RlqEVZHVNzThUWwcrNy4EslucHQAO7DVr6MWKHl28rpczZZnSsf0gHqIMAbJEMTKhw==",
      ],
    },
  },
};

const platform = `${process.platform}-${process.arch}`;
const pieces = PIECES[platform];
if (pieces === undefined) throw new Error(`There is no runtime for ${platform} yet`);
const run = (command, args, options = {}) =>
  execFileSync(command, args, { encoding: "utf8", maxBuffer: 1e8, ...options });

async function download(name) {
  const { url, digest } = pieces[name];
  const [algorithm, encoding, expected] = digest;
  const file = join(CACHE, basename(url));
  const matches = () =>
    createHash(algorithm).update(readFileSync(file)).digest(encoding) === expected;
  mkdirSync(CACHE, { recursive: true });
  if (!existsSync(file) || !matches()) {
    console.log(`Downloading ${url}`);
    const answer = await fetch(url);
    if (!answer.ok) throw new Error(`${url} answered ${answer.status}`);
    writeFileSync(file, Buffer.from(await answer.arrayBuffer()));
    if (!matches()) {
      rmSync(file);
      throw new Error(`${url} does not have the expected digest`);
    }
  }
  // The folder is named after the digest: one that is there and whole does not have to be opened again.
  const folder = join(
    CACHE,
    `${name}-${createHash("sha256").update(expected).digest("hex").slice(0, 12)}`,
  );
  const whole = join(folder, ".whole");
  if (existsSync(whole)) return folder;
  rmSync(folder, { recursive: true, force: true });
  mkdirSync(folder, { recursive: true });
  run("tar", ["-xf", file, "-C", folder, "--strip-components=1"]);
  writeFileSync(whole, "");
  return folder;
}

/** What a Mach-O file asks for next to itself (`@rpath/…`, `@loader_path/…`). */
const asksFor = (file) =>
  run("otool", ["-L", file])
    .split("\n")
    .map((line) => /^\s+@[a-z_]+\/(?:.*\/)?([^/\s]+) \(/.exec(line)?.[1])
    .filter((name) => name !== undefined);

/**
 * Copies a binary for this processor only. Cutting the other half breaks its signature, and macOS
 * does not run arm64 code without one: it gets a local one, that the real one replaces when signing.
 */
function copyBinary(from, to) {
  mkdirSync(dirname(to), { recursive: true });
  const archs = run("lipo", ["-archs", from]).trim().split(" ");
  if (archs.length > 1)
    run("lipo", [from, "-thin", process.arch === "arm64" ? "arm64" : "x86_64", "-output", to]);
  else cpSync(from, to);
  run("chmod", ["755", to]);
  run("codesign", ["--force", "--sign", "-", to], { stdio: "ignore" });
}

rmSync(TARGET, { recursive: true, force: true });
const [node, postgres] = await Promise.all([download("node"), download("postgres")]);

cpSync(join(node, "LICENSE"), join(TARGET, "licenses", "node.txt"), { recursive: true });
cpSync(join(postgres, "LICENSE.md"), join(TARGET, "licenses", "postgres-binaries.md"));
cpSync(join(HERE, "licenses"), join(TARGET, "licenses", "postgres"), { recursive: true });
copyBinary(join(node, "bin", "node"), join(TARGET, "node", "bin", "node"));

// Of Postgres, its three programs, its modules and only the libraries that those ask for.
const native = join(postgres, "native");
const pg = join(TARGET, "postgres");
const queue = [];
const take = (from, to) => {
  copyBinary(from, to);
  queue.push(...asksFor(to));
};
for (const name of ["initdb", "pg_ctl", "postgres"])
  take(join(native, "bin", name), join(pg, "bin", name));
const modules = join(native, "lib", "postgresql");
for (const name of readdirSync(modules)) {
  const from = join(modules, name);
  if (!lstatSync(from).isFile()) continue;
  // Of its modules, the ones every database has: the language of the functions, the text search
  // dictionaries and the conversions between encodings. Mixto Lab uses no extension.
  if (/^(plpgsql|dict_snowball|\w+_and_\w+)\.(dylib|so)$/.test(name)) {
    take(from, join(pg, "lib", "postgresql", name));
  }
}
while (queue.length > 0) {
  const name = queue.pop();
  const to = join(pg, "lib", name);
  if (existsSync(to) || existsSync(join(pg, "lib", "postgresql", name))) continue;
  take(join(native, "lib", name), to);
}
cpSync(join(native, "share"), join(pg, "share"), { recursive: true });

// The server, as the image arranges it (`deploy/server/Dockerfile`).
const server = join(TARGET, "server");
const web = join(ROOT, "apps", "web");
cpSync(join(web, ".next", "standalone"), server, { recursive: true, verbatimSymlinks: true });
cpSync(join(web, ".next", "static"), join(server, "apps", "web", ".next", "static"), {
  recursive: true,
});
for (const [from, to] of [
  ["packages/db/dist/migrate.mjs", "ops/migrate.mjs"],
  ["packages/db/drizzle", "drizzle"],
  ["deploy/scheduler.mjs", "ops/scheduler.mjs"],
  ["deploy/direct-call.mjs", "ops/direct-call.mjs"],
  ["apps/web/dist/reset-link.mjs", "ops/reset-link.mjs"],
  ["apps/web/dist/check-config.mjs", "ops/check-config.mjs"],
  ["apps/web/src/fonts/outfit/OFL.txt", "licenses/fonts/outfit/OFL.txt"],
  ["apps/web/src/fonts/geist/OFL.txt", "licenses/fonts/geist/OFL.txt"],
  ["apps/web/src/licenses", "licenses"],
]) {
  cpSync(join(ROOT, from), join(server, to), { recursive: true });
}
for (const name of ["main.mjs", "start.mjs"])
  cpSync(join(HERE, "runtime", name), join(TARGET, name));
// The Google client of the app (ADR 0383). Without it the app is the same and Google is not on.
const { GOOGLE_DESKTOP_CLIENT_ID: id, GOOGLE_DESKTOP_CLIENT_SECRET: secret } = process.env;
if (Boolean(id) !== Boolean(secret))
  throw new Error(
    "The Google client needs GOOGLE_DESKTOP_CLIENT_ID and GOOGLE_DESKTOP_CLIENT_SECRET",
  );
if (id) writeFileSync(join(TARGET, "google-client.json"), `${JSON.stringify({ id, secret })}\n`);
else console.log("Without a Google client: this app does not bring that way of signing in");
console.log(run("du", ["-sh", ...readdirSync(TARGET).map((name) => join(TARGET, name)), TARGET]));
