// Los puertos de los recorridos (ADR 0235): cada corrida toma los suyos, dos a la vez
// no se pisan y lo que lanza muere con ella.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer } from "node:net";
import { createInterface } from "node:readline";
import { describe, it } from "node:test";
import { GUARDIA } from "../apps/web/e2e/lanzar.ts";
import {
  puertosDeLaCorrida,
  reservarPuertos,
  VARIABLE_DE_PUERTOS,
} from "../apps/web/e2e/puertos.ts";
import { sinComentarios } from "./compuerta/estatica.mjs";
import { escribeUnPuerto } from "./compuerta/puertos.mjs";

const MODULO = new URL("../apps/web/e2e/puertos.ts", import.meta.url).href;
const nombres = (cuantos) => Array.from({ length: cuantos }, (_, i) => `n${i}`);

/** Otra corrida: un proceso que toma sus puertos entre `candidatos` y los tiene hasta que muere. */
async function corrida(cuantos, candidatos) {
  const hijo = spawn(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `const { reservarPuertos } = await import(${JSON.stringify(MODULO)});
       try {
         const { puertos } = await reservarPuertos(${JSON.stringify(nombres(cuantos))}, ${JSON.stringify(candidatos)});
         console.log(JSON.stringify(Object.values(puertos)));
       } catch (error) {
         console.log(JSON.stringify(error.message));
       }
       process.stdin.resume();`,
    ],
    { stdio: ["pipe", "pipe", "inherit"] },
  );
  const [linea] = await once(createInterface({ input: hijo.stdout }), "line");
  const cerrar = async (señal = "SIGKILL") => {
    if (hijo.exitCode !== null || hijo.signalCode !== null) return;
    const salio = once(hijo, "exit");
    hijo.kill(señal);
    await salio;
  };
  return { dado: JSON.parse(linea), cerrar };
}

/** Seis números que ahora están libres, para que dos corridas tengan que disputarlos. */
async function seisLibres() {
  const { puertos, liberar } = await reservarPuertos(nombres(6));
  await liberar();
  return Object.values(puertos);
}

describe("los puertos de una corrida", () => {
  it("dos corridas a la vez no eligen el mismo, aunque nadie escuche todavía en ellos", async () => {
    const candidatos = await seisLibres();
    const [una, otra] = await Promise.all([corrida(3, candidatos), corrida(3, candidatos)]);
    try {
      // O cada una se llevó tres, o una se quedó sin suficientes; nunca uno repetido.
      const dados = [una.dado, otra.dado].filter(Array.isArray).flat();
      assert.equal(new Set(dados).size, dados.length);
      assert.ok(dados.length >= 3);
    } finally {
      await Promise.all([una.cerrar(), otra.cerrar()]);
    }
  });

  it("los de una corrida viva no se dan, y los de una que murió sin aviso vuelven a darse", async () => {
    const candidatos = await seisLibres();
    const viva = await corrida(6, candidatos);
    try {
      await assert.rejects(reservarPuertos(["a"], candidatos), /no hay 1 puertos libres/);
    } finally {
      await viva.cerrar("SIGKILL");
    }
    const { puertos, liberar } = await reservarPuertos(nombres(6), candidatos);
    assert.deepEqual(Object.values(puertos), candidatos);
    await liberar();
  });

  it("salta el que otro programa ya usa, escuche en una dirección o en todas", async () => {
    for (const direccion of ["127.0.0.1", "0.0.0.0"]) {
      const [ocupado, libre] = await seisLibres();
      const otro = createServer();
      await new Promise((resolve) => otro.listen(ocupado, direccion, resolve));
      try {
        const { puertos, liberar } = await reservarPuertos(["a"], [ocupado, libre]);
        assert.equal(puertos.a, libre, direccion);
        await liberar();
      } finally {
        await new Promise((resolve) => otro.close(resolve));
      }
    }
  });

  it("quedan en el entorno para los procesos que la corrida lanza", async () => {
    const antes = process.env[VARIABLE_DE_PUERTOS];
    delete process.env[VARIABLE_DE_PUERTOS];
    try {
      const primeros = await puertosDeLaCorrida(["a", "b"]);
      assert.deepEqual(await puertosDeLaCorrida(["a", "b"]), primeros);
      await assert.rejects(puertosDeLaCorrida(["c"]), /quítala/);
    } finally {
      if (antes === undefined) delete process.env[VARIABLE_DE_PUERTOS];
      else process.env[VARIABLE_DE_PUERTOS] = antes;
    }
  });

  it("env.ts no escribe ninguno", () => {
    const fuente = readFileSync(new URL("../apps/web/e2e/env.ts", import.meta.url), "utf8");
    const escritos = sinComentarios(fuente).split("\n").filter(escribeUnPuerto);
    // Lo que queda escrito es la dirección de fábrica de Postgres, que no es de los recorridos.
    assert.deepEqual(
      escritos.filter((linea) => !linea.includes("postgres://")),
      [],
    );
  });
});

describe("la app que lanzan los recorridos", () => {
  it("muere si a quien la lanzó lo matan sin aviso", async () => {
    // El padre lanza un hijo que no saldría solo, con la guardia, y dice su número de proceso.
    const hijo = `process.stdout.write("listo\\n"); setInterval(() => {}, 1000);`;
    const padre = spawn(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `import { spawn } from "node:child_process";
         spawn(process.execPath, ["--import", ${JSON.stringify(GUARDIA)}, "-e", ${JSON.stringify(hijo)}], {
           stdio: ["ignore", "inherit", "inherit", "ipc"],
         });`,
      ],
      { stdio: ["ignore", "pipe", "inherit"] },
    );
    // La salida la tienen el padre y el hijo: se cierra cuando ya no queda ninguno.
    const cerrada = once(padre.stdout, "end");
    await once(createInterface({ input: padre.stdout }), "line");
    padre.kill("SIGKILL");
    await cerrada;
  });
});
