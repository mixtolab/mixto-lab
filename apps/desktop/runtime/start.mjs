// Runs a whole Mixto Lab on this computer, without Docker: a Postgres of its own, the server and the
// scheduler. `main.mjs` is what the window launches.
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  closeSync,
  constants,
  cpSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";

/** The first port that is tried. The one that was free is kept, so the address does not change. */
const FIRST_PORT = 47_600;
const READY_TIMEOUT_MS = 90_000;
const STOP_TIMEOUT_MS = 8_000;
/**
 * The server waits for the connections it has open, and the window leaves some it never used: nobody
 * else is on them. What it had halfway is in the database, which does close with all its time.
 */
const SERVER_STOP_TIMEOUT_MS = 1_500;

const wait = (ms) => new Promise((done) => setTimeout(done, ms));

/** Whether this computer lets us listen on that port. With 0, any that is free. */
export function freePort(port = 0) {
  return new Promise((done) => {
    const server = createServer();
    server.once("error", () => done(null));
    server.listen({ port, host: "127.0.0.1", exclusive: true }, () => {
      const { port: found } = server.address();
      server.close(() => done(found));
    });
  });
}

/** The address of the last time if it is still free, the first one or, if someone has it, any. */
export async function choosePort(previous) {
  for (const port of [previous, FIRST_PORT, 0]) {
    if (port === undefined) continue;
    const found = await freePort(port);
    if (found !== null) return found;
  }
  throw new Error("this computer has no free port");
}

/**
 * The secrets of this installation. They are made once and live in a file only its owner can read:
 * without them, what is stored cannot be opened again.
 */
export function readSettings(data) {
  const file = join(data, "settings.json");
  if (existsSync(file)) return JSON.parse(readFileSync(file, "utf8"));
  // With a database already there, new secrets would leave everything it keeps unreadable.
  if (existsSync(join(data, "database"))) {
    throw new Error(`${file} is missing, and without it the data of this folder cannot be opened`);
  }
  const settings = {
    databasePassword: randomBytes(24).toString("hex"),
    authSecret: randomBytes(48).toString("base64"),
    tickSecret: randomBytes(48).toString("base64"),
    masterKey: `k1:${randomBytes(32).toString("base64")}`,
  };
  saveSettings(data, settings);
  return settings;
}

/** Writes the whole file apart and renames it: a cut halfway does not lose the secrets. */
export function saveSettings(data, settings) {
  const file = join(data, "settings.json");
  const next = `${file}.new`;
  writeFileSync(next, `${JSON.stringify(settings, null, 2)}\n`, { mode: 0o600 });
  chmodSync(next, 0o600);
  renameSync(next, file);
}

/**
 * The Google client this version of the app brings, as the variables the server reads (ADR 0383).
 * Google gives one to each app and does not treat it as a secret: anybody can open the app and read
 * it. Without it there is no button of Google until whoever uses the app writes a client of theirs.
 */
export function googleClient(resources) {
  const file = join(resources, "google-client.json");
  if (!existsSync(file)) return {};
  const { id, secret } = JSON.parse(readFileSync(file, "utf8"));
  return { GOOGLE_CLIENT_ID: id, GOOGLE_CLIENT_SECRET: secret };
}

/** The last change of the database this version brings: `0053_page_icon`. */
export function lastChange(resources) {
  const journal = join(resources, "server", "drizzle", "meta", "_journal.json");
  return JSON.parse(readFileSync(journal, "utf8")).entries.at(-1).tag;
}

/** How many copies are kept: the one of this update and the one before. */
const COPIES = 2;

/**
 * Keeps the database as it is before a new version changes it, with nobody writing in it. On a Mac disk the
 * copy shares its blocks with the original, so it is made at once and takes no room until they differ.
 * If that change was already tried and failed, the copy of the first time is the good one: it stays.
 */
export function keepCopy(data, change) {
  const folder = join(data, "backups");
  const copy = join(folder, `before-${change}`);
  if (existsSync(copy)) return copy;
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const next = `${copy}.new`;
  rmSync(next, { recursive: true, force: true });
  cpSync(join(data, "database"), next, { recursive: true, mode: constants.COPYFILE_FICLONE });
  renameSync(next, copy);
  // The changes are numbered, so the order of the names is that of the versions.
  const copies = readdirSync(folder).filter((name) => /^before-[^.]+$/.test(name));
  for (const old of copies.sort().slice(0, -COPIES)) {
    rmSync(join(folder, old), { recursive: true, force: true });
  }
  return copy;
}

const isAlive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
};

/** Two at once over the same folder would write over each other. */
function takeFolder(data) {
  const file = join(data, "running.pid");
  if (existsSync(file)) {
    const pid = Number(readFileSync(file, "utf8"));
    if (Number.isInteger(pid) && pid > 0 && pid !== process.pid && isAlive(pid)) {
      throw new Error("Mixto Lab is already open");
    }
  }
  writeFileSync(file, String(process.pid));
  return () => rmSync(file, { force: true });
}

/** What the children see: nothing of the terminal or the session that launched the app. */
function cleanEnv(extra) {
  const env = {};
  for (const name of ["PATH", "HOME", "USER", "TMPDIR", "TEMP", "SystemRoot", "TZ"]) {
    if (process.env[name] !== undefined) env[name] = process.env[name];
  }
  return { ...env, ...extra };
}

export async function start({ resources, data, tell, onDeath }) {
  mkdirSync(data, { recursive: true, mode: 0o700 });
  const release = takeFolder(data);
  const logs = join(data, "logs");
  mkdirSync(logs, { recursive: true });
  const bin = (name) => join(resources, "postgres", "bin", name);
  const node = join(resources, "node", "bin", "node");
  const cluster = join(data, "database");
  const children = [];
  let stopping = false;

  const launch = (name, command, args, options) => {
    const log = openSync(join(logs, `${name}.log`), "w");
    const child = spawn(command, args, { ...options, stdio: ["ignore", log, log] });
    closeSync(log);
    const ended = new Promise((done) => {
      child.once("error", (error) => done(error.message));
      child.once("exit", (code, signal) => done(`exited with ${code ?? signal}`));
    });
    const entry = { name, child, ended, alive: true };
    ended.then((how) => {
      entry.alive = false;
      if (!stopping && options.stays) onDeath(`${name} ${how}`);
    });
    children.push(entry);
    return entry;
  };
  const once = (name, command, args, options) => {
    const r = spawnSync(command, args, { encoding: "utf8", ...options });
    writeFileSync(join(logs, `${name}.log`), `${r.stdout ?? ""}${r.stderr ?? ""}`);
    if (r.error) throw r.error;
    if (r.status !== 0) throw new Error(`${name} exited with ${r.status}`);
  };

  const stop = async () => {
    if (stopping) return;
    stopping = true;
    // The other way round: first whoever uses the database, and the database at the end.
    for (const { child, ended, alive, name } of [...children].reverse()) {
      if (!alive) continue;
      const limit = name === "server" ? SERVER_STOP_TIMEOUT_MS : STOP_TIMEOUT_MS;
      // For Postgres, SIGINT is the fast stop: it cuts the sessions and closes its files well.
      child.kill(name === "postgres" ? "SIGINT" : "SIGTERM");
      const late = await Promise.race([ended.then(() => false), wait(limit).then(() => true)]);
      if (late) child.kill("SIGKILL");
    }
    release();
  };

  try {
    const settings = readSettings(data);
    const port = await choosePort(settings.port);
    if (port !== settings.port) {
      settings.port = port;
      saveSettings(data, settings);
    }
    const databasePort = await freePort();

    tell({ event: "step", step: "database" });
    const locale = { LC_ALL: undefined, LANG: "en_US.UTF-8" };
    const change = lastChange(resources);
    let copy;
    if (!existsSync(join(cluster, "PG_VERSION"))) {
      // What a cut in the middle of creating it left is not a database yet.
      rmSync(cluster, { recursive: true, force: true });
      const password = join(data, "password.tmp");
      writeFileSync(password, settings.databasePassword, { mode: 0o600 });
      const fresh = `${cluster}.new`;
      rmSync(fresh, { recursive: true, force: true });
      try {
        once(
          "initdb",
          bin("initdb"),
          [
            ...["-D", fresh, "-U", "mixto", "-E", "UTF8", `--pwfile=${password}`],
            ...["--auth=scram-sha-256", "--lc-collate=C", "--lc-ctype=en_US.UTF-8"],
          ],
          { env: cleanEnv(locale) },
        );
      } finally {
        rmSync(password, { force: true });
      }
      renameSync(fresh, cluster);
    } else {
      // A computer that was switched off, or a kill, can leave the previous one running.
      const status = spawnSync(bin("pg_ctl"), ["status", "-D", cluster], { env: cleanEnv({}) });
      if (status.status === 0) {
        once("postgres-stop", bin("pg_ctl"), ["stop", "-w", "-m", "fast", "-D", cluster], {
          env: cleanEnv({}),
        });
      }
      if (settings.lastChange !== change) copy = keepCopy(data, change);
    }
    const setting = (name, value) => ["-c", `${name}=${value}`];
    const postgres = launch(
      "postgres",
      bin("postgres"),
      [
        ...["-D", cluster, "-p", String(databasePort)],
        ...setting("listen_addresses", "127.0.0.1"),
        ...setting("unix_socket_directories", ""),
        ...setting("max_connections", "50"),
        ...setting("shared_buffers", "64MB"),
      ],
      { env: cleanEnv(locale), stays: true },
    );

    const common = {
      DATABASE_URL: `postgres://mixto:${settings.databasePassword}@127.0.0.1:${databasePort}/postgres`,
      NODE_ENV: "production",
      NEXT_TELEMETRY_DISABLED: "1",
    };
    const server = join(resources, "server");
    tell({ event: "step", step: "migrations" });
    await untilItAccepts(databasePort, postgres);
    const migrate = launch("migrations", node, [join(server, "ops", "migrate.mjs")], {
      cwd: server,
      env: cleanEnv(common),
    });
    const how = await migrate.ended;
    if (how !== "exited with 0") {
      const kept = copy ? `. The database as it was is in ${copy}` : "";
      throw new Error(`the migrations ${how}${kept}`);
    }
    if (settings.lastChange !== change) {
      settings.lastChange = change;
      saveSettings(data, settings);
    }

    tell({ event: "step", step: "server" });
    const url = `http://localhost:${port}`;
    const app = launch("server", node, [join(server, "apps", "web", "server.js")], {
      cwd: server,
      stays: true,
      env: cleanEnv({
        ...common,
        HOSTNAME: "127.0.0.1",
        PORT: String(port),
        APP_URL: url,
        AUTH_SECRET: settings.authSecret,
        TICK_SECRET: settings.tickSecret,
        MASTER_KEY: settings.masterKey,
        RUN_MODE: "server",
        INSTANCE_COUNT: "1",
        DESKTOP_APP: "1",
        ...googleClient(resources),
        FILES_DRIVER: "disk",
        FILES_DIR: join(data, "files"),
      }),
    });
    mkdirSync(join(data, "files"), { recursive: true });
    await untilHealthy(`http://127.0.0.1:${port}/api/health`, app);
    launch("scheduler", node, [join(server, "ops", "scheduler.mjs")], {
      stays: true,
      env: cleanEnv({
        TICK_URL: `http://127.0.0.1:${port}/api/internal/tick`,
        TICK_SECRET: settings.tickSecret,
      }),
    });
    tell({ event: "ready", url });
    return { stop, url };
  } catch (error) {
    await stop();
    throw error;
  }
}

/** Waits until something is true, and gives up if the process that has to make it true dies. */
async function until(check, entry, what) {
  const limit = Date.now() + READY_TIMEOUT_MS;
  while (Date.now() < limit) {
    if (!entry.alive) throw new Error(`${entry.name} ${await entry.ended}`);
    if (await check()) return;
    await wait(100);
  }
  throw new Error(`${what} did not answer in ${READY_TIMEOUT_MS / 1000} s`);
}

const untilHealthy = (url, entry) =>
  until(
    () =>
      fetch(url, { signal: AbortSignal.timeout(5_000) }).then(
        (r) => r.ok,
        () => false,
      ),
    entry,
    "the server",
  );

/** Postgres accepts sessions when it answers the first message of its protocol, not when it listens. */
const untilItAccepts = (port, entry) =>
  until(
    () =>
      new Promise((done) => {
        import("node:net").then(({ connect }) => {
          const socket = connect({ port, host: "127.0.0.1" });
          const end = (value) => {
            socket.destroy();
            done(value);
          };
          socket.setTimeout(2_000, () => end(false));
          socket.once("error", () => end(false));
          socket.once("connect", () => {
            const user = Buffer.from("user\0mixto\0database\0postgres\0\0");
            const head = Buffer.alloc(8);
            head.writeInt32BE(user.length + 8, 0);
            head.writeInt32BE(196_608, 4);
            socket.write(Buffer.concat([head, user]));
          });
          // `R` asks for the password: it is up. `E` is an error, such as "it is starting".
          socket.once("data", (answer) => end(answer.toString("latin1", 0, 1) === "R"));
        });
      }),
    entry,
    "the database",
  );
