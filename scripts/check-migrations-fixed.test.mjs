import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("./check-migrations-fixed.mjs", import.meta.url));
const D = "packages/db/drizzle";
const entrada = (idx, when, tag) => ({
  idx,
  version: "7",
  when,
  tag,
  breakpoints: true,
});
const BASE_ENTRADAS = [entrada(0, 100, "0000_a"), entrada(1, 200, "0001_b")];

let repo;
const git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8" });
const escribir = (ruta, texto) => {
  mkdirSync(join(repo, ruta, ".."), { recursive: true });
  writeFileSync(join(repo, ruta), texto);
};
const diario = (entradas) =>
  escribir(
    `${D}/meta/_journal.json`,
    `${JSON.stringify({ version: "7", dialect: "postgresql", entries: entradas }, null, 2)}\n`,
  );
const confirmar = (msg) => {
  git("add", "-A");
  git("commit", "-q", "--allow-empty", "-m", msg);
};
/** Corre el guion contra la base; cada caso parte de la base y vuelve a ella. */
const correr = (base) => spawnSync("node", [SCRIPT, base], { cwd: repo, encoding: "utf8" });
/** Arma un caso: aplica `cambio` sobre la base, lo guarda en un commit y corre el guion. */
function caso(cambio) {
  git("checkout", "-q", "--detach", "base");
  cambio();
  confirmar("caso");
  return correr("base");
}

before(() => {
  repo = mkdtempSync(join(tmpdir(), "migraciones-fijas-"));
  git("init", "-q");
  git("config", "user.email", "prueba@example.com");
  git("config", "user.name", "Prueba");
  git("config", "commit.gpgsign", "false");
  escribir(`${D}/0000_a.sql`, "create table a (id int);\n");
  escribir(`${D}/0001_b.sql`, "create table b (id int);\n");
  escribir(`${D}/meta/0000_snapshot.json`, '{"id":"a"}\n');
  escribir(`${D}/meta/0001_snapshot.json`, '{"id":"b"}\n');
  diario(BASE_ENTRADAS);
  confirmar("base");
  git("tag", "base");
});
after(() => rmSync(repo, { recursive: true, force: true }));

const falla = (r, patron) => {
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, patron);
};

test("sin cambios: pasa", () => {
  const r = caso(() => {});
  assert.equal(r.status, 0, r.stderr);
});

test("editar un .sql: falla y dice cuál", () => {
  falla(
    caso(() => escribir(`${D}/0001_b.sql`, "create table b (id bigint);\n")),
    /0001_b\.sql/,
  );
});

test("borrar un .sql: falla y dice cuál", () => {
  falla(
    caso(() => rmSync(join(repo, `${D}/0000_a.sql`))),
    /0000_a\.sql/,
  );
});

test("renombrar un .sql: falla y dice cuál", () => {
  falla(
    caso(() => renameSync(join(repo, `${D}/0001_b.sql`), join(repo, `${D}/0001_c.sql`))),
    /0001_b\.sql/,
  );
});

test("cambiar la fecha de una entrada del diario: falla y dice cuál", () => {
  falla(
    caso(() => diario([entrada(0, 100, "0000_a"), entrada(1, 250, "0001_b")])),
    /0001_b/,
  );
});

test("meter una entrada a mitad del diario: falla", () => {
  falla(
    caso(() =>
      diario([entrada(0, 100, "0000_a"), entrada(1, 150, "0000_x"), entrada(2, 200, "0001_b")]),
    ),
    /0001_b/,
  );
});

test("quitar la última entrada del diario: falla y dice cuál", () => {
  falla(
    caso(() => diario([BASE_ENTRADAS[0]])),
    /0001_b/,
  );
});

test("borrar el diario: falla", () => {
  falla(
    caso(() => rmSync(join(repo, `${D}/meta/_journal.json`))),
    /0000_a/,
  );
});

test("migración nueva, su foto y su entrada al final: pasa", () => {
  const r = caso(() => {
    escribir(`${D}/0002_c.sql`, "create table c (id int);\n");
    escribir(`${D}/meta/0002_snapshot.json`, '{"id":"c"}\n');
    diario([...BASE_ENTRADAS, entrada(2, 300, "0002_c")]);
  });
  assert.equal(r.status, 0, r.stderr);
});

test("tocar la foto de una migración vieja: pasa, a propósito", () => {
  const r = caso(() => escribir(`${D}/meta/0000_snapshot.json`, '{"id":"otra"}\n'));
  assert.equal(r.status, 0, r.stderr);
});

test("un commit base que no existe: falla y lo dice", () => {
  falla(correr("0123456789abcdef0123456789abcdef01234567"), /no existe en esta copia/);
});

test("sin commit base: falla", () => {
  const r = spawnSync("node", [SCRIPT], { cwd: repo, encoding: "utf8" });
  falla(r, /Falta el commit base/);
});

test("cambios sin guardar en un commit también se miran", () => {
  git("checkout", "-q", "--detach", "base");
  escribir(`${D}/0000_a.sql`, "drop table a;\n");
  const r = correr("base");
  git("checkout", "-q", "--", ".");
  falla(r, /0000_a\.sql/);
});
