// Pruebas de `deploy/server/install.sh` al actualizar, sin Docker ni git: `docker` y `git` se
// cambian por órdenes de prueba puestas primero en el PATH. Lo que miran es qué dice el guion
// cuando la versión no arranca: qué respaldo nombra y qué versión deja anotada en `.env`
// (ADR 0061, "Cambios de la revisión"); y que no sigue si otro contenedor alcanza la base o si
// algo más sigue conectado a ella (ADR 0064, decisión del 20-nov-2026).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

const SCRIPT = join(import.meta.dirname, "server", "install.sh");

/**
 * Los contenedores de la instalación que siguen andando al actualizar, además de la base: el
 * proxy y el respaldo. Cada línea: id|nombre|proyecto|servicio|suelto|anda.
 */
const OWN_CONTAINERS = [
  "c-proxy|/mixto-proxy-1|mixto|proxy|False|true",
  "c-respaldo|/mixto-backup-1|mixto|backup|False|true",
];

/** La fecha de la última migración de cada versión inventada: la nueva trae una más. */
const OLD = { version: "aaaaaaaaaaaa", lastMigration: 1000 };
const NEW = { version: "bbbbbbbbbbbb", lastMigration: 2000 };

/**
 * Arma una instalación de prueba: la copia del guion, el diario de migraciones del código y un
 * `.env` de una instalación que ya existe. El estado va en archivos que la prueba cambia:
 * `code-version` (lo que contesta git), `base-last` (la última migración que anotó la base),
 * `build-fails` y `up-fails` (si están, esa orden falla), `closed-backups` (si está, las carpetas
 * de los respaldos quedan sin permiso para quien corre el guion, como en una máquina Linux, donde
 * son del usuario del servicio de respaldo), `sessions` (lo que contesta la base al preguntar
 * quién sigue conectado; sin el archivo, la pregunta falla) y `containers` (los contenedores que
 * están en la red de la base, además de ella: una línea `id|nombre|proyecto|servicio|suelto|anda`
 * por cada uno; sin el archivo, Docker no contesta). Cada orden a Docker queda anotada en
 * `docker-calls`.
 */
function setup({ running, code, base }) {
  const root = mkdtempSync(join(tmpdir(), "mixto-install-"));
  const server = join(root, "deploy", "server");
  const meta = join(root, "packages", "db", "drizzle", "meta");
  const bin = join(root, "bin");
  mkdirSync(server, { recursive: true });
  mkdirSync(meta, { recursive: true });
  mkdirSync(bin);
  copyFileSync(SCRIPT, join(server, "install.sh"));
  writeFileSync(
    join(server, ".env"),
    `SITE_ADDRESS='bi.ejemplo.test'\nAPP_URL='https://bi.ejemplo.test'\nMIXTO_VERSION='${running.version}'\n`,
  );

  const state = (name, value) => writeFileSync(join(root, name), `${value}\n`);
  /** El código de esta copia: lo que contesta git y el diario de sus migraciones. */
  const checkout = ({ version, lastMigration }) => {
    state("code-version", version);
    const entries = [500, lastMigration].map((when, idx) => ({
      idx,
      version: "7",
      when,
      tag: `000${idx}_inventada`,
      breakpoints: true,
    }));
    writeFileSync(join(meta, "_journal.json"), JSON.stringify({ entries }, null, 2));
  };
  checkout(code);
  state("base-last", base.lastMigration);
  state("clock", 0);
  state("sessions", "0|");
  state("containers", OWN_CONTAINERS.join("\n"));

  const stub = (name, body) => {
    writeFileSync(join(bin, name), `#!/bin/sh\nset -eu\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  };
  stub(
    "git",
    `case "$*" in
  *--short*) cat "${root}/code-version" ;;
esac`,
  );
  // Lo que hace Docker en una actualización, con lo justo: el respaldo anota la versión de
  // `.env` y la última migración de la base, y construir y levantar fallan si la prueba lo pide.
  stub(
    "docker",
    `if [ "$1" != compose ]; then
  # Lo que el guion le pregunta a Docker sin pasar por compose: en qué redes está la base, qué
  # contenedores hay en ellas y qué es cada uno.
  printf 'docker %s\n' "$*" >>"${root}/docker-calls"
  [ -f "${root}/containers" ] || exit 1
  for last in "$@"; do :; done
  case "$1" in
    inspect)
      if [ "$last" = contenedor-de-la-base ]; then
        echo "mixto|red-de-la-base "
      else
        line="$(grep "^$last|" "${root}/containers")" || exit 1
        echo "\${line#*|}"
      fi
      ;;
    network) echo "contenedor-de-la-base $(cut -d'|' -f1 "${root}/containers" | tr '\n' ' ')" ;;
  esac
  exit 0
fi
shift
printf '%s\n' "$*" >>"${root}/docker-calls"
case "$*" in
  "ps -a -q db" | "ps -q db") echo contenedor-de-la-base ;;
  exec*psql*)
    cat >/dev/null
    [ -f "${root}/sessions" ] || exit 2
    cat "${root}/sessions"
    ;;
  run*"backup now antes-de-actualizar")
    tick=$(( $(cat "${root}/clock") + 1 ))
    echo "$tick" >"${root}/clock"
    dir="backups/mixto-2026010\${tick}T000000Z-antes-de-actualizar"
    mkdir -p "$dir"
    version="$(sed -n "s/^MIXTO_VERSION='\\(.*\\)'$/\\1/p" .env)"
    printf '{"format":1,"createdAt":"x","mixtoVersion":"%s","lastMigrationAt":%s,"database":"database.dump","files":"files.tar.gz"}\\n' \\
      "$version" "$(cat "${root}/base-last")" >"$dir/manifest.json"
    [ ! -f "${root}/closed-backups" ] || chmod 000 "$dir"
    ;;
  run*"ops/check-config.mjs") [ ! -f "${root}/check-fails" ] ;;
  run*"--entrypoint sh backup -c"*)
    [ ! -f "${root}/reading-fails" ] || exit 1
    # Una orden dentro del servicio de respaldo: ve la carpeta como /backups y puede abrir todo.
    for last in "$@"; do :; done
    [ ! -f "${root}/closed-backups" ] || chmod 700 backups/mixto-*
    status=0
    sh -c "$(printf '%s' "$last" | sed "s|/backups|backups|g")" || status=$?
    [ ! -f "${root}/closed-backups" ] || chmod 000 backups/mixto-*
    exit "$status"
    ;;
  build*) [ ! -f "${root}/build-fails" ] ;;
  up*--build*) [ ! -f "${root}/build-fails" ] && [ ! -f "${root}/up-fails" ] ;;
  up*--remove-orphans*) [ ! -f "${root}/up-fails" ] ;;
esac`,
  );

  const install = () =>
    spawnSync("/bin/sh", [join(server, "install.sh")], {
      encoding: "utf8",
      env: { PATH: `${bin}:${process.env.PATH}` },
    });
  return {
    checkout,
    install,
    /** Falla (o deja de fallar) construir la imagen o levantar la versión. */
    fails: (what, yes = true) => {
      if (yes) state(`${what}-fails`, 1);
      else rmSync(join(root, `${what}-fails`), { force: true });
    },
    migrateBaseTo: ({ lastMigration }) => state("base-last", lastMigration),
    /** Lo que contesta la base al preguntar quién sigue conectado; `null`: la pregunta falla. */
    sessions: (answer) => {
      if (answer === null) rmSync(join(root, "sessions"), { force: true });
      else state("sessions", answer);
    },
    /**
     * Los contenedores que están en la red de la base además de los de la instalación; `null`:
     * Docker no contesta.
     */
    containers: (others) => {
      if (others === null) rmSync(join(root, "containers"), { force: true });
      else state("containers", [...OWN_CONTAINERS, ...others].join("\n"));
    },
    /** Las órdenes a Docker de la última vez que corrió el guion, y se empieza a anotar de nuevo. */
    dockerCalls: () => {
      const file = join(root, "docker-calls");
      const calls = existsSync(file) ? readFileSync(file, "utf8").trim().split("\n") : [];
      rmSync(file, { force: true });
      return calls;
    },
    /** Desde aquí, quien corre el guion no puede abrir las carpetas de los respaldos. */
    closeBackups: () => state("closed-backups", 1),
    version: () => /^MIXTO_VERSION='(.*)'$/m.exec(readFileSync(join(server, ".env"), "utf8"))?.[1],
    backups: () =>
      existsSync(join(server, "backups")) ? readdirSync(join(server, "backups")).sort() : [],
    manifest: (name) => {
      chmodSync(join(server, "backups", name), 0o700);
      return JSON.parse(readFileSync(join(server, "backups", name, "manifest.json")));
    },
    cleanup: () => {
      const backups = join(server, "backups");
      for (const name of existsSync(backups) ? readdirSync(backups) : []) {
        chmodSync(join(backups, name), 0o700);
      }
      rmSync(root, { recursive: true });
    },
  };
}

/** Una instalación que corría la versión anterior y se actualizó bien a la nueva. */
function updatedToNew() {
  const t = setup({ running: OLD, code: NEW, base: OLD });
  const update = t.install();
  assert.equal(update.status, 0, update.stderr);
  t.migrateBaseTo(NEW);
  return t;
}

/** Lo que nombra el guion como respaldo a restaurar, si nombra alguno. */
const named = (stderr) => [...stderr.matchAll(/mixto-[0-9TZ]+-antes-de-actualizar/g)].map(String);

/** Las órdenes que cambian algo: respaldar, construir, levantar la versión, migrar. */
const changes = (calls) =>
  // `build app` es la imagen de prueba de la configuración: no cambia la instalación.
  calls.filter((call) => /backup now|^build$|--remove-orphans|migrate/.test(call));

describe("install.sh al actualizar", () => {
  it("si la versión nueva no acepta la configuración, no detiene la app ni cambia nada", () => {
    const t = setup({ running: OLD, code: NEW, base: OLD });
    try {
      t.fails("check");
      const update = t.install();
      assert.equal(update.status, 1);
      assert.match(update.stderr, /does not accept this configuration/);
      const calls = t.dockerCalls();
      assert.deepEqual(
        calls.filter((call) => /^stop|^up /.test(call)),
        [],
      );
      assert.deepEqual(changes(calls), []);
      assert.deepEqual(t.backups(), []);
      assert.equal(t.version(), OLD.version);
    } finally {
      t.cleanup();
    }
  });

  it("la comprobación va antes de detener la app", () => {
    const t = setup({ running: OLD, code: NEW, base: OLD });
    try {
      const update = t.install();
      assert.equal(update.status, 0, update.stderr);
      const calls = t.dockerCalls();
      const at = (pattern) => calls.findIndex((call) => pattern.test(call));
      assert.ok(at(/ops\/check-config\.mjs$/) >= 0);
      assert.ok(at(/ops\/check-config\.mjs$/) < at(/^stop app scheduler$/));
    } finally {
      t.cleanup();
    }
  });

  describe("antes de cambiar nada, comprueba que no quede ninguna instancia: ni un contenedor que alcance la base ni una sesión abierta", () => {
    it("si no queda nadie, sigue: pregunta después de detener la app y antes del respaldo", () => {
      const t = setup({ running: OLD, code: NEW, base: OLD });
      try {
        const update = t.install();
        assert.equal(update.status, 0, update.stderr);
        const calls = t.dockerCalls();
        const at = (pattern) => calls.findIndex((call) => pattern.test(call));
        assert.ok(at(/^stop app scheduler$/) < at(/^exec -T db psql/));
        assert.ok(at(/^up -d --wait db$/) < at(/^exec -T db psql/));
        assert.ok(at(/^exec -T db psql/) < at(/backup now antes-de-actualizar/));
        // Los contenedores se miran con la app ya detenida, antes que las sesiones.
        assert.ok(at(/^up -d --wait db$/) < at(/^docker network inspect/));
        assert.ok(at(/^docker network inspect/) < at(/^exec -T db psql/));
        assert.equal(t.version(), NEW.version);
      } finally {
        t.cleanup();
      }
    });

    it("si otro contenedor alcanza la base, no sigue aunque no tenga ninguna conexión abierta, dice cuál y no cambia nada", () => {
      const t = setup({ running: OLD, code: NEW, base: OLD });
      try {
        // Una instancia levantada con `docker compose run` y otra con `docker run --network`. Sin
        // tráfico sueltan sus conexiones: la base no ve a ninguna de las dos en este momento.
        t.containers([
          "c-suelta|/mixto-app-run-1a2b3c|mixto|app|True|true",
          "c-a-mano|/instancia-a-mano||||true",
        ]);
        t.sessions("0|");
        const update = t.install();
        assert.equal(update.status, 1);
        assert.match(
          update.stderr,
          /another container can still reach the database: instancia-a-mano mixto-app-run-1a2b3c/,
        );
        assert.match(update.stderr, /Nothing was changed/);
        assert.deepEqual(changes(t.dockerCalls()), []);
        assert.deepEqual(t.backups(), []);
        assert.equal(t.version(), OLD.version);

        // Un servicio de la instalación levantado suelto (un respaldo a mano, por ejemplo) también
        // cuenta: no es el que el guion espera encontrar.
        t.containers(["c-respaldo-suelto|/mixto-backup-run-9f|mixto|backup|True|true"]);
        assert.match(t.install().stderr, /can still reach the database: mixto-backup-run-9f/);
        // Y uno de otra instalación en la misma red, aunque su servicio se llame igual.
        t.containers(["c-otra|/otra-proxy-1|otra|proxy|False|true"]);
        assert.match(t.install().stderr, /can still reach the database: otra-proxy-1/);
        assert.equal(t.version(), OLD.version);

        // Detenidas, la misma orden sigue. Un contenedor que ya no anda no cuenta.
        t.containers(["c-suelta|/mixto-app-run-1a2b3c|mixto|app|True|false"]);
        const again = t.install();
        assert.equal(again.status, 0, again.stderr);
        assert.equal(t.version(), NEW.version);
      } finally {
        t.cleanup();
      }
    });

    it("si no puede preguntar qué contenedores alcanzan la base, no sigue y no cambia nada", () => {
      const t = setup({ running: OLD, code: NEW, base: OLD });
      try {
        t.containers(null);
        const update = t.install();
        assert.equal(update.status, 1);
        assert.match(update.stderr, /Could not check which containers can reach the database/);
        assert.deepEqual(changes(t.dockerCalls()), []);
        assert.deepEqual(t.backups(), []);
        assert.equal(t.version(), OLD.version);
      } finally {
        t.cleanup();
      }
    });

    it("si queda una sesión, no sigue, dice cuál y no cambia nada", () => {
      const t = setup({ running: OLD, code: NEW, base: OLD });
      try {
        t.sessions(
          "1|pid 4242 (user mixto, application none, connected since 2026-01-01 00:00:00+00, idle)",
        );
        const update = t.install();
        assert.equal(update.status, 1);
        assert.match(update.stderr, /still connected to the database: pid 4242 \(user mixto/);
        assert.match(update.stderr, /run \.\/install\.sh again/);
        assert.deepEqual(changes(t.dockerCalls()), []);
        assert.deepEqual(t.backups(), []);
        assert.equal(t.version(), OLD.version);

        // Detenida esa instancia, la misma orden sigue.
        t.sessions("0|");
        assert.equal(t.install().status, 0);
        assert.equal(t.version(), NEW.version);
      } finally {
        t.cleanup();
      }
    });

    it("si no puede preguntar, o la base no contesta un número, no sigue y no cambia nada", () => {
      const t = setup({ running: OLD, code: NEW, base: OLD });
      try {
        for (const answer of [null, "", "algo|raro"]) {
          t.sessions(answer);
          const update = t.install();
          assert.equal(update.status, 1);
          assert.match(update.stderr, /Could not check that nothing else is connected/);
          assert.deepEqual(changes(t.dockerCalls()), []);
          assert.deepEqual(t.backups(), []);
          assert.equal(t.version(), OLD.version);
        }
      } finally {
        t.cleanup();
      }
    });
  });

  it("una actualización que sale bien respalda antes y anota la versión nueva", () => {
    const t = updatedToNew();
    try {
      assert.equal(t.version(), NEW.version);
      assert.deepEqual(
        t.backups().map((name) => t.manifest(name).mixtoVersion),
        [OLD.version],
      );
    } finally {
      t.cleanup();
    }
  });

  it("una actualización que no arranca deja anotada la versión anterior y nombra el respaldo recién tomado", () => {
    const t = setup({ running: OLD, code: NEW, base: OLD });
    try {
      t.fails("up");
      const update = t.install();
      assert.equal(update.status, 1);
      assert.equal(t.version(), OLD.version);
      assert.deepEqual(named(update.stderr), t.backups());
      assert.match(update.stderr, /To go back to the version that was running/);
    } finally {
      t.cleanup();
    }
  });

  // La vuelta atrás de docs/despliegue/restaurar.md: el código vuelve a la versión anterior y
  // `migrate` se niega, porque la base trae una migración que esa versión no tiene (ADR 0061).
  describe("la vuelta atrás: el código anterior sobre la base que migró la versión nueva", () => {
    it("nombra el respaldo de antes de actualizar, no el que acaba de tomar, y dice que es lo esperado", () => {
      const t = updatedToNew();
      try {
        t.checkout(OLD);
        t.fails("up");
        const back = t.install();
        assert.equal(back.status, 1);
        const [beforeUpdate, justTaken] = t.backups();
        assert.equal(t.manifest(beforeUpdate).mixtoVersion, OLD.version);
        assert.equal(t.manifest(justTaken).mixtoVersion, NEW.version);
        assert.deepEqual(named(back.stderr), [beforeUpdate]);
        assert.match(back.stderr, /expected/);
        assert.match(back.stderr, /restore\.sh --replace/);
      } finally {
        t.cleanup();
      }
    });

    it("lee las fichas por el servicio de respaldo: sirve aunque no pueda abrir esas carpetas", () => {
      const t = setup({ running: OLD, code: NEW, base: OLD });
      try {
        t.closeBackups();
        assert.equal(t.install().status, 0);
        t.migrateBaseTo(NEW);
        t.checkout(OLD);
        t.fails("up");
        const back = t.install();
        assert.equal(back.status, 1);
        const [beforeUpdate] = t.backups();
        assert.deepEqual(named(back.stderr), [beforeUpdate]);
        assert.match(back.stderr, /expected/);
        assert.match(back.stderr, new RegExp(`newer version \\(${NEW.version}\\)`));
        assert.equal(t.version(), OLD.version);
      } finally {
        t.cleanup();
      }
    });

    it("deja anotada la versión de este código, que es la que corre al restaurar", () => {
      const t = updatedToNew();
      try {
        t.checkout(OLD);
        t.fails("up");
        t.install();
        assert.equal(t.version(), OLD.version);
      } finally {
        t.cleanup();
      }
    });

    it("corrido dos veces sin restaurar, no nombra el respaldo que tomó sobre la base nueva", () => {
      const t = updatedToNew();
      try {
        t.checkout(OLD);
        t.fails("up");
        t.install();
        const again = t.install();
        assert.equal(again.status, 1);
        const [beforeUpdate, , overNewBase] = t.backups();
        // El tercero anota la versión de este código, pero su base es la de la versión nueva.
        assert.equal(t.manifest(overNewBase).mixtoVersion, OLD.version);
        assert.equal(t.manifest(overNewBase).lastMigrationAt, NEW.lastMigration);
        assert.deepEqual(named(again.stderr), [beforeUpdate]);
        assert.equal(t.version(), OLD.version);
        // La versión anotada ya es esta: no la presenta como "la versión nueva".
        assert.doesNotMatch(again.stderr, new RegExp(`newer version \\(${OLD.version}\\)`));
        assert.match(again.stderr, /expected/);
      } finally {
        t.cleanup();
      }
    });

    it("con dos respaldos de esta versión, nombra el más nuevo", () => {
      // Ida, vuelta (restaurando) y otra ida: quedan dos respaldos tomados con la versión anterior.
      const t = updatedToNew();
      try {
        t.checkout(OLD);
        t.migrateBaseTo(OLD);
        assert.equal(t.install().status, 0);
        t.checkout(NEW);
        assert.equal(t.install().status, 0);
        t.migrateBaseTo(NEW);

        t.checkout(OLD);
        t.fails("up");
        const back = t.install();
        const ofOld = t.backups().filter((name) => t.manifest(name).mixtoVersion === OLD.version);
        assert.equal(ofOld.length, 2);
        assert.deepEqual(named(back.stderr), [ofOld[1]]);
      } finally {
        t.cleanup();
      }
    });

    it("si ningún respaldo es de esta versión, lo dice y no nombra ninguno", () => {
      const t = updatedToNew();
      try {
        // Otra versión anterior, con las mismas migraciones, de la que no hay respaldo.
        t.checkout({ version: "cccccccccccc", lastMigration: OLD.lastMigration });
        t.fails("up");
        const back = t.install();
        assert.equal(back.status, 1);
        assert.deepEqual(named(back.stderr), []);
        assert.match(back.stderr, /none is named/);
        assert.match(back.stderr, /mixtoVersion/);
        // La versión queda anotada igual: la imagen de este código es la que quedó hecha.
        assert.equal(t.version(), "cccccccccccc");
      } finally {
        t.cleanup();
      }
    });

    it("si no puede leer las fichas, lo dice, no nombra ninguno y la versión anotada vuelve", () => {
      const t = updatedToNew();
      try {
        t.checkout(OLD);
        t.fails("up");
        t.fails("reading");
        const back = t.install();
        assert.equal(back.status, 1);
        assert.deepEqual(named(back.stderr), []);
        assert.match(back.stderr, /could not be read/);
        assert.equal(t.version(), NEW.version);
      } finally {
        t.cleanup();
      }
    });

    it("si la imagen no alcanza a construirse, la versión anotada sigue siendo la que estaba", () => {
      const t = updatedToNew();
      try {
        t.checkout(OLD);
        t.fails("build");
        const back = t.install();
        assert.equal(back.status, 1);
        // La imagen sigue siendo la de la versión nueva, y la base también.
        assert.equal(t.version(), NEW.version);
      } finally {
        t.cleanup();
      }
    });
  });
});
