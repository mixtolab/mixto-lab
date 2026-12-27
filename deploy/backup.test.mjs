// Pruebas de `deploy/server/backup.sh` sin Postgres ni Docker: las órdenes que usa (`pg_dump`,
// `psql`, `date`, `sleep`) se cambian por otras de prueba puestas primero en el PATH. Así se
// puede adelantar el reloj y hacer fallar un respaldo a propósito. Lo demás (`tar`,
// `sha256sum`, `find`) es lo del sistema. Solo corre en Linux, donde corre el servicio.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

const SERVER = join(import.meta.dirname, "server");
const SCRIPT = join(SERVER, "backup.sh");
const skip = process.platform !== "linux";
const LAST_MIGRATION = "1700000000000";

const epoch = (iso) => String(Math.floor(Date.parse(iso) / 1000));

/** Arma una carpeta de trabajo con las órdenes de prueba y dice cómo correr el respaldo ahí. */
function setup({ now }) {
  const root = mkdtempSync(join(tmpdir(), "mixto-backup-"));
  const bin = join(root, "bin");
  const backups = join(root, "backups");
  const files = join(root, "files");
  mkdirSync(bin);
  mkdirSync(join(files, "exportes"), { recursive: true });
  mkdirSync(join(files, ".tmp"));
  writeFileSync(join(files, "exportes", "informe.txt"), "contenido inventado\n");
  writeFileSync(join(files, ".tmp", "resto"), "escritura cortada\n");
  writeFileSync(join(root, "now"), epoch(now));

  const realDate = execFileSync("sh", ["-c", "command -v date"], { encoding: "utf8" }).trim();
  const stub = (name, body) => {
    writeFileSync(join(bin, name), `#!/bin/sh\nset -eu\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  };
  // El reloj es el del archivo `now`.
  stub("date", `exec ${realDate} -d "@$(cat "${root}/now")" "$@"`);
  // Dormir adelanta el reloj un paso fijo. Al llegar a `end`, detiene al servicio.
  stub(
    "sleep",
    `now=$(( $(cat "${root}/now") + $(cat "${root}/step") ))
echo "$now" >"${root}/now"
echo "$1" >>"${root}/sleeps"
if [ "$now" -ge "$(cat "${root}/end")" ]; then kill "$PPID"; fi`,
  );
  // Falla tantas veces como diga `dump-failures`, dejando el archivo a medias; después escribe.
  stub(
    "pg_dump",
    `for arg in "$@"; do case "$arg" in --file=*) out="\${arg#--file=}" ;; esac; done
left=$(cat "${root}/dump-failures" 2>/dev/null || echo 0)
if [ "$left" -gt 0 ]; then
  echo $((left - 1)) >"${root}/dump-failures"
  printf 'a medias' >"$out"
  exit 1
fi
printf 'base inventada' >"$out"`,
  );
  stub(
    "psql",
    `case "$*" in
  *to_regclass*) if [ -f "${root}/not-migrated" ]; then echo f; else echo t; fi ;;
  *) echo ${LAST_MIGRATION} ;;
esac`,
  );

  const run = (args, env = {}) =>
    spawnSync("/bin/sh", [SCRIPT, ...args], {
      encoding: "utf8",
      env: {
        PATH: `${bin}:${process.env.PATH}`,
        BACKUP_DIR: backups,
        FILES_DIR: files,
        MIXTO_VERSION: "version-de-prueba",
        ...env,
      },
    });
  /** Corre el servicio diario con el reloj adelantando `stepSeconds` por espera, hasta `until`. */
  const runLoop = ({ stepSeconds, until, env }) => {
    writeFileSync(join(root, "step"), String(stepSeconds));
    writeFileSync(join(root, "end"), epoch(until));
    return run(["loop"], env);
  };
  const published = () =>
    existsSync(backups) ? readdirSync(backups).filter((name) => name.startsWith("mixto-")) : [];
  return {
    root,
    backups,
    run,
    runLoop,
    published,
    cleanup: () => rmSync(root, { recursive: true }),
  };
}

describe("los guiones del modo servidor", () => {
  it("no tienen errores de sintaxis", () => {
    for (const name of ["install.sh", "backup.sh", "restore.sh"]) {
      const check = spawnSync("sh", ["-n", join(SERVER, name)], { encoding: "utf8" });
      assert.equal(check.status, 0, `${name}: ${check.stderr}`);
    }
  });
});

describe("un respaldo", { skip }, () => {
  it("deja una carpeta completa, con sus huellas, que solo puede leer quien administra", () => {
    const t = setup({ now: "2026-03-10T15:04:05Z" });
    try {
      const result = t.run(["now", "antes-de-probar"]);
      assert.equal(result.status, 0, result.stderr);
      const name = "mixto-20260310T150405Z-antes-de-probar";
      assert.deepEqual(t.published(), [name]);
      const folder = join(t.backups, name);
      assert.deepEqual(readdirSync(folder).sort(), [
        "SHA256SUMS",
        "database.dump",
        "files.tar.gz",
        "manifest.json",
      ]);
      assert.equal(statSync(folder).mode & 0o777, 0o700);
      for (const file of readdirSync(folder)) {
        assert.equal(statSync(join(folder, file)).mode & 0o777, 0o600, file);
      }
      const sums = spawnSync("sha256sum", ["-c", "--quiet", "SHA256SUMS"], { cwd: folder });
      assert.equal(sums.status, 0);
      const manifest = JSON.parse(readFileSync(join(folder, "manifest.json"), "utf8"));
      assert.equal(manifest.lastMigrationAt, Number(LAST_MIGRATION));
      assert.equal(manifest.mixtoVersion, "version-de-prueba");
      // Los archivos van; los restos de escrituras cortadas, no.
      const listed = execFileSync("tar", ["-tzf", join(folder, "files.tar.gz")], {
        encoding: "utf8",
      });
      assert.match(listed, /exportes\/informe\.txt/);
      assert.doesNotMatch(listed, /\.tmp/);
      assert.match(result.stdout, /"msg":"backup.done"/);
    } finally {
      t.cleanup();
    }
  });

  it("si la copia de la base falla, no queda publicado y termina con error", () => {
    const t = setup({ now: "2026-03-10T15:04:05Z" });
    try {
      writeFileSync(join(t.root, "dump-failures"), "1");
      const result = t.run(["now", "antes-de-actualizar"]);
      assert.notEqual(result.status, 0);
      assert.deepEqual(t.published(), []);
      // Tampoco queda la carpeta a medias.
      assert.deepEqual(readdirSync(t.backups), []);
      assert.match(result.stdout, /"msg":"backup.failed"/);
      assert.doesNotMatch(result.stdout, /"msg":"backup.done"/);
    } finally {
      t.cleanup();
    }
  });

  it("de una base que todavía no migró sale con la migración en cero", () => {
    const t = setup({ now: "2026-03-10T15:04:05Z" });
    try {
      writeFileSync(join(t.root, "not-migrated"), "");
      const result = t.run(["now"]);
      assert.equal(result.status, 0, result.stderr);
      const [name] = t.published();
      const manifest = JSON.parse(readFileSync(join(t.backups, name, "manifest.json"), "utf8"));
      assert.equal(manifest.lastMigrationAt, 0);
    } finally {
      t.cleanup();
    }
  });

  it("rechaza una etiqueta con otros caracteres", () => {
    const t = setup({ now: "2026-03-10T15:04:05Z" });
    try {
      const result = t.run(["now", "../afuera"]);
      assert.notEqual(result.status, 0);
      assert.deepEqual(t.published(), []);
    } finally {
      t.cleanup();
    }
  });

  it("borra los diarios más viejos que los días pedidos y deja los que llevan etiqueta", () => {
    const t = setup({ now: "2026-03-10T15:04:05Z" });
    try {
      const old = new Date(Date.now() - 5 * 24 * 60 * 60_000);
      for (const name of ["mixto-20260301T030000Z", "mixto-20260301T020000Z-antes-de-actualizar"]) {
        mkdirSync(join(t.backups, name), { recursive: true });
        utimesSync(join(t.backups, name), old, old);
      }
      const result = t.run(["now"], { BACKUP_KEEP_DAYS: "3" });
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(t.published().sort(), [
        "mixto-20260301T020000Z-antes-de-actualizar",
        "mixto-20260310T150405Z",
      ]);
    } finally {
      t.cleanup();
    }
  });
});

describe("el respaldo diario", { skip }, () => {
  it("respalda una vez por día, aunque ninguna mirada caiga en el minuto exacto", () => {
    // Parte a las 09:40 sin respaldo de hoy (el servicio no corría a las 03:00): respalda al
    // volver. Al día siguiente, la primera mirada desde las 03:00 cae a las 03:03.
    const t = setup({ now: "2026-03-10T09:40:00Z" });
    try {
      t.runLoop({ stepSeconds: 420, until: "2026-03-11T12:00:00Z", env: { BACKUP_TIME: "03:00" } });
      assert.deepEqual(t.published().sort(), ["mixto-20260310T094000Z", "mixto-20260311T030300Z"]);
      assert.equal(readFileSync(join(t.backups, ".last-daily"), "utf8").trim(), "2026-03-11");
    } finally {
      t.cleanup();
    }
  });

  it("no respalda antes de la hora", () => {
    const t = setup({ now: "2026-03-10T00:10:00Z" });
    try {
      t.runLoop({ stepSeconds: 420, until: "2026-03-10T02:59:00Z", env: { BACKUP_TIME: "03:00" } });
      assert.deepEqual(t.published(), []);
    } finally {
      t.cleanup();
    }
  });

  it("si falla, reintenta el mismo día y anota el día recién cuando sale bien", () => {
    const t = setup({ now: "2026-03-10T03:07:00Z" });
    try {
      writeFileSync(join(t.root, "dump-failures"), "2");
      const result = t.runLoop({
        stepSeconds: 600,
        until: "2026-03-10T06:00:00Z",
        env: { BACKUP_TIME: "03:00" },
      });
      // Falló a las 03:07 y a las 03:17; salió a las 03:27 y no se repitió.
      assert.deepEqual(t.published(), ["mixto-20260310T032700Z"]);
      assert.equal(result.stdout.match(/"msg":"backup.failed"/g)?.length, 2);
      // Tras cada falla espera los diez minutos del reintento, no la mirada de siempre.
      const sleeps = readFileSync(join(t.root, "sleeps"), "utf8").trim().split("\n");
      assert.deepEqual(sleeps.slice(0, 3), ["600", "600", "20"]);
    } finally {
      t.cleanup();
    }
  });
});
