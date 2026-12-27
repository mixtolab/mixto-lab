// Los archivos del repositorio salen con fin de línea LF en toda máquina, tenga la conversión que
// tenga (`core.autocrlf`). Con CRLF, los guiones de `deploy/server` no corren (`#!/bin/sh` con un
// retorno de carro pegado), ni en la máquina ni dentro de los contenedores, que son Linux, y las
// migraciones cambian de huella (ADR 0061, "Cambios de la revisión"). Lo fija `.gitattributes`.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";

const ROOT = join(import.meta.dirname, "..");
const git = (args, input) =>
  execFileSync("git", args, { cwd: ROOT, encoding: "utf8", input, maxBuffer: 64 * 1024 * 1024 });

/** Los archivos que git lleva, y lo que contesta por cada uno para un atributo. */
const tracked = git(["ls-files", "-z"]).split("\0").filter(Boolean);
function attribute(name) {
  // Con `-z`, cada respuesta son tres campos: archivo, atributo y valor.
  const fields = git(["check-attr", "-z", "--stdin", name], tracked.join("\0")).split("\0");
  const values = new Map();
  for (let i = 0; i + 2 < fields.length; i += 3) values.set(fields[i], fields[i + 2]);
  return values;
}

describe("los fines de línea del repositorio", () => {
  const eol = attribute("eol");
  const text = attribute("text");
  /** Lo que tiene que correr en Linux tal cual: los guiones y lo que arma la instalación. */
  const scripts = tracked.filter((file) => file.startsWith("deploy/") || file.endsWith(".sh"));

  it("git saca con LF los guiones de deploy/, tenga la máquina la conversión que tenga", () => {
    assert.ok(scripts.includes("deploy/server/install.sh"));
    assert.ok(scripts.includes("deploy/server/backup.sh"));
    assert.ok(scripts.includes("deploy/server/restore.sh"));
    assert.deepEqual(
      scripts.filter((file) => eol.get(file) !== "lf"),
      [],
    );
  });

  it("y todo lo demás: ningún archivo queda a merced de la conversión de la máquina", () => {
    // Un archivo marcado como binario (`-text`) no se convierte nunca. Cualquier otro lleva LF.
    const exposed = tracked.filter((file) => text.get(file) !== "unset" && eol.get(file) !== "lf");
    assert.deepEqual(exposed, []);
  });

  it("ningún guion de esta copia trae un retorno de carro", () => {
    const shell = tracked.filter((file) => file.endsWith(".sh"));
    assert.ok(shell.length >= 3);
    assert.deepEqual(
      shell.filter((file) => readFileSync(join(ROOT, file)).includes("\r")),
      [],
    );
  });
});
