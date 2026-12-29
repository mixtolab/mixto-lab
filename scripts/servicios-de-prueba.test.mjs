// Los servicios reales de las pruebas se nombran en cuatro lugares, y ninguno puede leer a los otros:
// la compuerta corre sola, sacada de main (ADR 0119); las suites son TypeScript de un paquete;
// `ci.yml` y `turbo.json` no son código. Aquí se comprueba que digan lo mismo.
//
// Con SQL Server se separaron dos: la compuerta no conocía el servicio que `ci.yml` ya exigía, y
// `turbo.json` no entregaba su variable, así que sus pruebas se saltaban sin avisar.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  KNOWN_TEST_SERVICES,
  PG17_TEST_VARIABLES,
  REQUIRE_SERVICES_VARIABLE,
  S3_TEST_VARIABLES,
} from "../packages/connectors/src/testing/services-env.ts";
import { direccion, listaExigida, SERVICIOS, VARIABLE_LISTA } from "./compuerta/servicios.mjs";

const RAIZ = fileURLToPath(new URL("..", import.meta.url));
const TURBO = join(RAIZ, "node_modules", ".bin", "turbo");
const NOMBRES = Object.keys(SERVICIOS).sort();
const VARIABLES = Object.values(SERVICIOS).flat();

/**
 * Los trabajos de `ci.yml`: su texto y las variables de su `env`. Se lee por la sangría, que es la que
 * fija el formato del repo; si cambiara, no aparecería el trabajo de la compuerta y la prueba cae.
 */
function trabajosDeCi() {
  const lineas = readFileSync(join(RAIZ, ".github/workflows/ci.yml"), "utf8").split("\n");
  const trabajos = [];
  // `env: &name` names a block and `env: *name` uses it again (ADR 0301).
  const named = new Map();
  let trabajo;
  let enEnv = false;
  for (const linea of lineas.slice(lineas.indexOf("jobs:") + 1)) {
    const nombre = /^ {2}([\w-]+):$/.exec(linea)?.[1];
    if (nombre !== undefined) {
      trabajo = { nombre, texto: "", env: {} };
      trabajos.push(trabajo);
      enEnv = false;
      continue;
    }
    if (trabajo === undefined) continue;
    trabajo.texto += `${linea}\n`;
    if (/^ {4}\S/.test(linea)) {
      const block = /^ {4}env:(?: ([&*])([\w-]+))?$/.exec(linea);
      enEnv = block !== null && block[1] !== "*";
      if (block?.[1] === "&") named.set(block[2], trabajo.env);
      if (block?.[1] === "*") trabajo.env = named.get(block[2]);
    }
    const variable = enEnv ? /^ {6}(\w+): (.+)$/.exec(linea) : null;
    if (variable !== null) trabajo.env[variable[1]] = variable[2].replace(/^"(.*)"$/, "$1");
  }
  return trabajos;
}

describe("los servicios de las pruebas se llaman igual en todas partes", () => {
  it("la compuerta exige los mismos que conocen las suites, con las mismas variables", () => {
    assert.equal(VARIABLE_LISTA, REQUIRE_SERVICES_VARIABLE);
    assert.deepEqual(NOMBRES, [...KNOWN_TEST_SERVICES].sort());
    assert.deepEqual(SERVICIOS.s3, [...S3_TEST_VARIABLES]);
    assert.deepEqual(SERVICIOS.pg17, [...PG17_TEST_VARIABLES]);
  });

  it("los trabajos de ci.yml que corren las pruebas los exigen todos y dan sus variables", () => {
    const conPruebas = trabajosDeCi().filter((t) => /lanzador\.sh|matrix\.command/.test(t.texto));
    assert.deepEqual(
      conPruebas.map((t) => t.nombre),
      ["suite", "gate-part", "gate"],
      "no encontré en ci.yml los trabajos que corren las pruebas",
    );
    for (const { nombre, env } of conPruebas) {
      assert.deepEqual([...listaExigida(env)].sort(), NOMBRES, nombre);
      assert.deepEqual(
        VARIABLES.filter((variable) => (env[variable] ?? "") === ""),
        [],
        `al trabajo ${nombre} le faltan estas variables`,
      );
    }
  });

  it("ningún otro trabajo de ci.yml exige un servicio que no existe", () => {
    const exigen = trabajosDeCi().filter((t) => VARIABLE_LISTA in t.env);
    assert.ok(exigen.length > 1, "no encontré en ci.yml los trabajos que exigen servicios");
    for (const { nombre, env } of exigen) {
      const desconocidos = [...listaExigida(env)].filter((servicio) => !(servicio in SERVICIOS));
      assert.deepEqual(desconocidos, [], `el trabajo ${nombre} exige servicios que no existen`);
    }
  });

  it("turbo le entrega sus variables a las pruebas de cada paquete", () => {
    // Medido con turbo de verdad y no leyendo `turbo.json`: así cuentan los comodines y el
    // `turbo.json` de un paquete que cambie los suyos.
    assert.ok(existsSync(TURBO), "falta turbo: corre `pnpm install` antes de esta prueba");
    const pedidas = [...VARIABLES, VARIABLE_LISTA];
    const salida = execFileSync(TURBO, ["run", "test", "--dry=json"], {
      cwd: RAIZ,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        ...Object.fromEntries(pedidas.map((variable) => [variable, "x"])),
        TURBO_TELEMETRY_DISABLED: "1",
      },
    });
    const pruebas = JSON.parse(salida.slice(salida.indexOf("{"))).tasks.filter(
      (tarea) => tarea.task === "test" && tarea.command !== "<NONEXISTENT>",
    );
    assert.ok(pruebas.length > 0, "no encontré ningún paquete con pruebas");
    for (const { package: paquete, environmentVariables } of pruebas) {
      const entregadas = new Set(
        (environmentVariables.passthrough ?? []).map((par) => par.slice(0, par.indexOf("="))),
      );
      assert.deepEqual(
        pedidas.filter((variable) => !entregadas.has(variable)),
        [],
        `turbo no le entrega estas variables a las pruebas de ${paquete}`,
      );
    }
  });
});

describe("a dónde llama la compuerta para saber si un servicio está", () => {
  it("sin puerto escrito va el de su protocolo", () => {
    const puertos = {
      postgres: 5432,
      postgresql: 5432,
      redis: 6379,
      rediss: 6379,
      mysql: 3306,
      sqlserver: 1433,
      mongodb: 27017,
    };
    for (const [protocolo, puerto] of Object.entries(puertos)) {
      assert.deepEqual(direccion(`${protocolo}://u:p@servidor`), { host: "servidor", puerto });
    }
    assert.deepEqual(direccion("sqlserver://u:p@servidor:15"), { host: "servidor", puerto: 15 });
  });

  it("de un protocolo que no conoce no supone el puerto", () => {
    assert.throws(() => direccion("oracle://u:p@servidor"), /no dice el puerto/);
    assert.deepEqual(direccion("oracle://u:p@servidor:15"), { host: "servidor", puerto: 15 });
  });
});
