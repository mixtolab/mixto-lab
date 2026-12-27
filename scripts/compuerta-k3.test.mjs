// K3 de la compuerta (ADR 0139): sin residuos y ningún puerto fuera de su archivo. Piezas sueltas;
// la corrida de punta a punta está en `compuerta.test.mjs`.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { correr, vigilarGrupos } from "./compuerta/ejecutar.mjs";
import { DONDE_VAN_LOS_PUERTOS, escribeUnPuerto } from "./compuerta/puertos.mjs";
import { leerFotoDeBase, leerProcesos, PREFIJO_DE_LA_FOTO } from "./compuerta/residuos.mjs";

describe("un puerto escrito", () => {
  it("lo ve en sus formas, y no ve el puerto libre ni uno que se calcula", () => {
    // Armados por partes: esta prueba no escribe ningún puerto.
    const n = 4000 + 321;
    for (const linea of [
      `fetch("http://localhost:${n}/x")`,
      `const url = "postgres://u:p@127.0.0.1:${n}/b";`,
      `createServer({ port: ${n} })`,
      `servidor.listen(${n}, "127.0.0.1");`,
      `export const FLOWS_SMTP_PORT = ${n};`,
      `env: { SMTP_PORT: "${n}" },`,
      `const puerto = ${n};`,
      `spawn("next", ["start", "--port", "${n}"]);`,
    ]) {
      assert.equal(escribeUnPuerto(linea), true, linea);
    }
    for (const linea of [
      `servidor.listen(0, "127.0.0.1");`,
      "const url = `http://localhost:$" + "{puerto}/x`;",
      "const port = servidor.address().port;",
      `{ viewport: { width: ${n} } }`,
      `const reportes = ${n};`,
      `const support = ${n};`,
    ]) {
      assert.equal(escribeUnPuerto(linea), false, linea);
    }
  });

  it("el archivo que sí puede escribirlos es el que lee el turno de los recorridos", () => {
    assert.equal(DONDE_VAN_LOS_PUERTOS, "apps/web/e2e/env.ts");
  });
});

describe("lo que no se puede leer no se da por vacío", () => {
  it("una lista de procesos con una línea que no es de ps es un error", () => {
    assert.throws(() => leerProcesos("  12 12 node a\nps: illegal option\n"), /no entiendo/);
  });

  it("una foto de la base sin respuesta, con error o incompleta es un error", () => {
    assert.throws(() => leerFotoDeBase(""), /a tiempo/);
    assert.throws(
      () => leerFotoDeBase(`${PREFIJO_DE_LA_FOTO}{"error":"sin permiso"}`),
      /sin permiso/,
    );
    assert.throws(() => leerFotoDeBase(`${PREFIJO_DE_LA_FOTO}{"bases":[]}`), /no trae/);
  });
});

describe("los procesos que deja un comando", () => {
  it("anota el que sigue en su grupo cuando el comando termina", async () => {
    const carpeta = mkdtempSync(join(tmpdir(), "compuerta-k3-"));
    const guion = join(carpeta, "deja.mjs");
    writeFileSync(
      guion,
      'import { spawn } from "node:child_process";\n' +
        `const h = spawn(process.execPath, ["-e", 'require("node:net").createServer().listen(0)'], { stdio: "ignore" });\n` +
        "console.log(h.pid);\nh.unref();\n",
    );
    const vigia = vigilarGrupos();
    let suelto = null;
    try {
      const r = await correr(process.execPath, [guion], { cwd: carpeta, env: process.env });
      suelto = Number(r.salida.trim());
      const { vivos, errores } = vigia.detener();
      assert.deepEqual(errores, []);
      assert.deepEqual(
        vivos.map((v) => v.pid),
        [suelto],
      );
    } finally {
      vigia.detener();
      // Es un proceso que arrancó esta prueba, y sigue vivo: su número no pasó a otro.
      if (suelto !== null) process.kill(suelto, "SIGKILL");
      rmSync(carpeta, { recursive: true, force: true });
    }
  });
});
