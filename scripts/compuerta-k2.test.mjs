// Las piezas de K2 (ADR 0139): qué líneas dependen del reloj, la carga y sus declaraciones. La
// compuerta entera se prueba en `compuerta.test.mjs`.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { arrancarCarga } from "./compuerta/carga.mjs";
import { tapar } from "./compuerta/codigo.mjs";
import { cruzar, leerDeclaraciones, usarLasDeCarga } from "./compuerta/declaracion.mjs";
import { dependeDelReloj } from "./compuerta/reloj.mjs";

const clase = (linea) => dependeDelReloj(linea, tapar(linea));
const DORMIR_SQL = ["pg", "sleep"].join("_");

describe("qué líneas dependen del reloj", () => {
  it("las esperas y los tiempos medidos", () => {
    for (const linea of [
      "await new Promise((r) => setTimeout(r, 150));",
      "setInterval(mirar, 10);",
      "await page.waitForTimeout(1300);",
      "await sleep(30);",
      "await delay (30);",
      'import { setTimeout as pausa } from "node:timers/promises";',
      `await sql(\`select ${DORMIR_SQL}(2)\`);`,
      `const consulta = "select ${DORMIR_SQL}_for('1 s')";`,
    ]) {
      assert.equal(clase(linea), "espera", linea);
    }
    for (const linea of [
      "const empezo = Date.now();",
      "expect(performance.now() - empezo).toBeLessThan(5_000);",
      "const t = process.hrtime.bigint();",
      "const ms = new Date().getTime() - empezo;",
    ]) {
      assert.equal(clase(linea), "tiempo medido", linea);
    }
  });

  it("un tope, una comparación, una cadena o un comentario no cuentan", () => {
    for (const linea of [
      'it("lenta", { timeout: 30_000 }, async () => {});',
      "expect(filas.length).toBeLessThan(10);",
      "await vi.waitFor(() => expect(listo).toBe(true));",
      "const aviso = 'no usar setTimeout(r, 10) ni Date.now()';",
      "// antes había un sleep(30) y un Date.now()",
      `// ${DORMIR_SQL}(2) colgaba la prueba`,
      "const fecha = new Date(0).getTime();",
    ]) {
      assert.equal(clase(linea), null, linea);
    }
  });
});

describe("la carga", () => {
  it("arranca los procesos pedidos, sigue entera mientras viven y al detenerla no queda ninguno", async () => {
    const carga = await arrancarCarga({ env: process.env });
    try {
      assert.equal(carga.cuantos, carga.pids.length);
      assert.equal(carga.entera(), true);
      process.kill(carga.pids[0], "SIGKILL");
      await terminaron([carga.pids[0]]);
      assert.equal(carga.entera(), false);
    } finally {
      carga.detener();
    }
    await terminaron(carga.pids);
    assert.deepEqual(carga.pids.filter(vivo), []);
  });

  it("si quien la arrancó muere con kill -9, los procesos de carga terminan solos", async () => {
    const carpeta = mkdtempSync(join(tmpdir(), "compuerta-carga-"));
    const guion = join(carpeta, "padre.mjs");
    const modulo = fileURLToPath(new URL("./compuerta/carga.mjs", import.meta.url));
    writeFileSync(
      guion,
      `import { arrancarCarga } from ${JSON.stringify(modulo)};
const carga = await arrancarCarga({ env: process.env });
console.log(JSON.stringify(carga.pids));
process.stdin.resume();
`,
    );
    const padre = spawn(process.execPath, [guion], {
      env: { ...process.env, COMPUERTA_QUEMADORES: "2" },
      stdio: ["pipe", "pipe", "inherit"],
    });
    try {
      const pids = await new Promise((resolver, rechazar) => {
        padre.stdout.once("data", (t) => resolver(JSON.parse(String(t))));
        padre.once("exit", () => rechazar(new Error("el padre salió antes de avisar")));
      });
      assert.equal(pids.length, 2);
      assert.deepEqual(pids.filter(vivo), pids);
      padre.kill("SIGKILL");
      await terminaron(pids);
      assert.deepEqual(pids.filter(vivo), []);
    } finally {
      padre.kill("SIGKILL");
      rmSync(carpeta, { recursive: true, force: true });
    }
  });

  it("un proceso de carga que no arranca es un error, no una corrida sin carga", async () => {
    // El ajuste se nombra por una variable: no es una dependencia de las tareas de turbo.
    const ajuste = "COMPUERTA_QUEMADOR";
    const antes = process.env[ajuste];
    process.env[ajuste] = join(tmpdir(), "no-existe-quemador.mjs");
    try {
      await assert.rejects(arrancarCarga({ env: process.env }), /un proceso de carga salió/);
    } finally {
      if (antes === undefined) delete process.env[ajuste];
      else process.env[ajuste] = antes;
    }
  });
});

function vivo(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Espera a que los procesos terminen; si no lo hacen, la aserción de quien llama lo dice. */
async function terminaron(pids) {
  for (let vuelta = 0; vuelta < 500 && pids.some(vivo); vuelta += 1) {
    await new Promise((r) => setImmediate(() => setTimeout(r, 20)));
  }
}

describe("las declaraciones de una falla con carga", () => {
  const texto = (...lineas) => `\`\`\`compuerta\n${lineas.join("\n")}\n\`\`\`\n`;

  it("valen aunque la prueba pase esta vez, si lo que nombran corrió con carga", () => {
    const { declaraciones } = leerDeclaraciones(
      texto(
        "falla-con-carga: a.test.ts :: uno | espera una respuesta real",
        "falla-con-carga-archivo: b.test.ts | mide un tiempo real",
        "falla-con-carga: c.test.ts :: no corrió | espera una respuesta real",
      ),
    );
    usarLasDeCarga(declaraciones, {
      pruebas: new Set(["a.test.ts :: uno"]),
      archivos: new Set(["a.test.ts", "b.test.ts"]),
    });
    const { sinUso } = cruzar([], declaraciones);
    assert.equal(sinUso.length, 1);
    assert.match(sinUso[0], /c\.test\.ts :: no corrió/);
  });

  it("otra clase de declaración sin uso sigue siendo un error aunque su archivo corriera", () => {
    const { declaraciones } = leerDeclaraciones(texto("reloj: a.test.ts | una razón larga"));
    usarLasDeCarga(declaraciones, { pruebas: new Set(), archivos: new Set(["a.test.ts"]) });
    assert.equal(cruzar([], declaraciones).sinUso.length, 1);
  });
});
