/**
 * The helper of the `verify-mixto` skill (ADR 0148): what decides what is done, without a browser.
 * Here it is also checked that each recipe of the map can be read and that the step table of the
 * skill is that of the helper.
 */
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { serviceSuite } from "@mixto/connectors/testing/services";
import { withServerLock } from "@mixto/db/testing";
import { describe, expect, it } from "vitest";
import {
  detenerLoArrancado,
  type Estado,
  esEstado,
  huellaDeFuentes,
  inicioDe,
  losArrancados,
  MARCA,
  nombreDeBase,
  quienPodriaSerElServidor,
  sigueSiendo,
} from "../e2e/verificar/instancia";
import {
  ACCIONES_CONOCIDAS,
  conGuardados,
  direccionDeLaInstancia,
  leerPasos,
  type Mensajes,
  resumirPantalla,
  textoBuscado,
} from "../e2e/verificar/pasos";
import { conPlazo, conTurno } from "../e2e/verificar/turno";

const RAIZ = fileURLToPath(new URL("../../..", import.meta.url));
const HABILIDAD = join(RAIZ, ".claude/skills/verify-mixto");
const mensajes = JSON.parse(
  readFileSync(join(RAIZ, "apps/web/messages/es.json"), "utf8"),
) as Mensajes;

describe("pasos", () => {
  it("parte la tanda por + y lee cada dato", () => {
    expect(leerPasos(["abrir", "ruta=/setup", "+", "llenar", "etiqueta=A", "valor=x=y"])).toEqual([
      { accion: "abrir", datos: { ruta: "/setup" } },
      { accion: "llenar", datos: { etiqueta: "A", valor: "x=y" } },
    ]);
  });

  it.each([
    [[], "ningún paso"],
    [["pulsar", "rol=button"], "no es una acción"],
    [["llenar", "etiqueta=A"], "falta `valor=`"],
    [["clic"], "señala con una sola"],
    [["clic", "rol=button", "texto=A"], "señala con una sola"],
    [["clic", "rol=button", "x=3"], "no entiende `x=`"],
    [["clic", "texto=A", "nombre=B"], "va con `rol=`"],
    [["clic", "rol=button", "dentro-texto=A"], "pide `dentro-rol=`"],
    [["clic", "rol=button", "rol=link"], "está dos veces"],
    [["clic", "button"], "clave=valor"],
  ])("rechaza %j", (argumentos, motivo) => {
    expect(() => leerPasos(argumentos)).toThrow(motivo);
  });

  it("lee un texto por su clave, con y sin parámetros", () => {
    const m = {
      a: { saludo: "Hola {quien}", uno: "Uno", varios: "{n, plural, one {#} other {#}}" },
    };
    expect(textoBuscado("@a.uno", m)).toBe("Uno");
    expect(textoBuscado("escrito", m)).toBe("escrito");
    expect(textoBuscado("@a.saludo{quien=Ana (1)}", m)).toBe("Hola Ana (1)");
    const abierto = textoBuscado("@a.saludo", m);
    expect(abierto).toBeInstanceOf(RegExp);
    expect(String(abierto)).toBe("/^Hola .+$/");
    expect(() => textoBuscado("@a.nada", m)).toThrow("no es un texto de la app");
    expect(() => textoBuscado("@a", m)).toThrow("forma @clave");
    expect(() => textoBuscado("@a.uno{quien=x}", m)).toThrow("no tiene {quien}");
    expect(() => textoBuscado("@a.varios", m)).toThrow("plural");
  });

  it("no deja pasar un valor que nadie guardó ni una dirección de afuera", () => {
    expect(conGuardados("a {{x}} b", { x: "1" })).toBe("a 1 b");
    expect(() => conGuardados("{{y}}", { x: "1" })).toThrow("no hay nada guardado");
    const base = "http://localhost:1";
    expect(direccionDeLaInstancia("/login", base)).toBe(`${base}/login`);
    for (const afuera of ["https://ejemplo.test/x", "//ejemplo.test/x"]) {
      expect(() => direccionDeLaInstancia(afuera, base)).toThrow("sale de la instancia");
    }
  });

  it("resume las listas largas sin esconder lo elegido", () => {
    const opciones = Array.from({ length: 20 }, (_, i) => `  - option "o${i}"`);
    opciones[15] += " [selected]";
    const resumen = resumirPantalla(["- combobox:", ...opciones, "- button"].join("\n"));
    expect(resumen).toContain('"o15" [selected]');
    expect(resumen).toContain("… y 15 opciones más");
    expect(resumen).not.toContain('"o10"');
    expect(resumen).toContain("- button");
  });
});

describe("la instancia", () => {
  it("un proceso se reconoce por su número y su hora de inicio, no por el número solo", async () => {
    const hijo = spawn(process.execPath, ["-e", "process.stdin.resume()"], { stdio: "pipe" });
    const pid = hijo.pid ?? 0;
    const inicio = inicioDe(pid) ?? "";
    expect(inicio).not.toBe("");
    expect(sigueSiendo({ pid, inicio })).toBe(true);
    expect(sigueSiendo({ pid, inicio: "Mon Jan  1 00:00:00 2001" })).toBe(false);
    const salio = once(hijo, "exit");
    hijo.stdin.end();
    await salio;
    expect(sigueSiendo({ pid, inicio })).toBe(false);
  });

  it("un proceso de la app que el estado no reconoce impide borrar; uno de otra carpeta, no", async () => {
    const copia = mkdtempSync(join(tmpdir(), "mixto-copia-"));
    const afuera = mkdtempSync(join(tmpdir(), "mixto-afuera-"));
    const app = join(copia, "apps/web");
    mkdirSync(app, { recursive: true });
    // Listens on a port the system gives, says so and goes on until its input is closed.
    const programa =
      "const s=require('net').createServer().listen(0,'localhost',()=>console.log(s.address().port));process.stdin.on('end',()=>process.exit(0)).resume()";
    const escuchar = async (cwd: string) => {
      const hijo = spawn(process.execPath, ["-e", programa], { cwd, stdio: "pipe" });
      const [dicho] = (await once(hijo.stdout, "data")) as [Buffer];
      return { hijo, puerto: Number(String(dicho)) };
    };
    const deLaApp = await escuchar(app);
    const ajeno = await escuchar(afuera);
    try {
      expect(quienPodriaSerElServidor(deLaApp.puerto, copia)).toEqual([deLaApp.hijo.pid]);
      expect(quienPodriaSerElServidor(ajeno.puerto, copia)).toEqual([]);
    } finally {
      for (const { hijo } of [deLaApp, ajeno]) {
        const salio = once(hijo, "exit");
        hijo.stdin.end();
        await salio;
      }
      rmSync(copia, { recursive: true, force: true });
      rmSync(afuera, { recursive: true, force: true });
    }
  });

  it("`arrancar` muerto entre lanzar y anotar: `limpiar` detiene ese servidor y ningún otro", async () => {
    const temporal = mkdtempSync(join(tmpdir(), "mixto-carrera-"));
    const web = join(RAIZ, "apps/web");
    // Like the app: changes its title, does not listen yet and stays alive.
    const servidor =
      "process.title='next-server '+'x'.repeat(200);require('fs').watch(process.execPath)";
    const modulo = new URL("../e2e/verificar/instancia.ts", import.meta.url).href;
    // The `arrancar`: launches like the real one, says the number only so the test looks at it and
    // dies suddenly before noting anything.
    const arrancar = `
      import { writeSync } from "node:fs";
      import { lanzarServidor } from ${JSON.stringify(modulo)};
      const app = lanzarServidor(${JSON.stringify(temporal)}, ["-e", ${JSON.stringify(servidor)}], {
        cwd: ${JSON.stringify(temporal)}, env: process.env });
      writeSync(1, String(app.pid));
      process.kill(process.pid, "SIGKILL");`;
    const muerto = spawn(
      process.execPath,
      ["--import", "tsx", "--input-type=module", "-e", arrancar],
      { cwd: web, stdio: ["ignore", "pipe", "inherit"] },
    );
    let dicho = "";
    muerto.stdout.on("data", (trozo: Buffer) => {
      dicho += String(trozo);
    });
    const [, senal] = (await once(muerto, "close")) as [number | null, string | null];
    const huerfano = Number(dicho);
    const ajenos: ChildProcess[] = [];
    try {
      expect(senal).toBe("SIGKILL");
      expect(inicioDe(huerfano)).not.toBeNull();
      // Two that are not of the instance: the same program without the mark, and someone who reads
      // it.
      const lector = `require('fs').openSync(${JSON.stringify(join(temporal, MARCA))},'r');`;
      for (const antes of ["", lector]) {
        const ajeno = spawn(
          process.execPath,
          ["-e", `${antes}console.log('listo');process.stdin.resume()`],
          { stdio: ["pipe", "pipe", "inherit"] },
        );
        ajenos.push(ajeno);
        await once(ajeno.stdout, "data");
      }
      expect(losArrancados(temporal).map(({ pid }) => pid)).toEqual([huerfano]);
      const dichos: string[] = [];
      await detenerLoArrancado({ temporal, puerto: 1, copia: RAIZ }, (t) => dichos.push(t));
      expect(inicioDe(huerfano)).toBeNull();
      expect(dichos).toEqual([`servidor detenido (pid ${huerfano}, SIGTERM)`]);
      for (const ajeno of ajenos) expect(inicioDe(ajeno.pid ?? 0)).not.toBeNull();
    } finally {
      // Only what this test started.
      for (const ajeno of ajenos) ajeno.kill("SIGKILL");
      if (inicioDe(huerfano) !== null) process.kill(huerfano, "SIGKILL");
      rmSync(temporal, { recursive: true, force: true });
    }
  });

  it("dos copias con la carpeta del mismo nombre no comparten base", () => {
    const una = nombreDeBase("/uno/copia");
    expect(una).not.toBe(nombreDeBase("/dos/copia"));
    expect(una).toMatch(/^mixto_verificar_copia_[0-9a-f]{8}$/);
    // Postgres cuts names at 63 characters: two cut ones could end up equal.
    expect(nombreDeBase(`/x/${"muy-largo-".repeat(20)}`).length).toBeLessThanOrEqual(63);
  });

  it("solo acepta un estado de su versión", () => {
    const estado: Estado = {
      esquema: 1,
      copia: "/c",
      puerto: 1,
      puertoDePostgres: "2",
      base: "b",
      fuente: null,
      temporal: "/t",
      evidencia: "/e",
      commit: "a",
      huella: "h",
      buildId: "i",
      servidor: null,
      lista: false,
    };
    expect(esEstado(estado)).toBe(true);
    expect(esEstado({ ...estado, esquema: 2 })).toBe(false);
    expect(esEstado({ ...estado, servidor: { pid: "1" } })).toBe(false);
    expect(esEstado({ ...estado, huella: undefined })).toBe(false);
  });

  it("la huella cambia con cualquier fuente, aunque no esté en un commit, y no con las pruebas", () => {
    // It is created and deleted inside the test: created on reading the file, a run that does not
    // reach this test left it behind.
    const carpeta = mkdtempSync(join(tmpdir(), "mixto-huella-"));
    try {
      execFileSync("git", ["init", "-q", carpeta]);
      const poner = (ruta: string, contenido: string) => {
        mkdirSync(dirname(join(carpeta, ruta)), { recursive: true });
        writeFileSync(join(carpeta, ruta), contenido);
      };
      poner("apps/web/src/a.ts", "1");
      const primera = huellaDeFuentes(carpeta);
      poner("apps/web/src/a.test.ts", "una prueba");
      poner("apps/web/e2e/b.ts", "un recorrido");
      poner("docs/c.md", "un documento");
      expect(huellaDeFuentes(carpeta)).toBe(primera);
      poner("apps/web/src/a.ts", "2");
      const segunda = huellaDeFuentes(carpeta);
      expect(segunda).not.toBe(primera);
      poner("packages/p/src/nuevo.ts", "");
      expect(huellaDeFuentes(carpeta)).not.toBe(segunda);
    } finally {
      rmSync(carpeta, { recursive: true, force: true });
    }
  });
});

describe("el plazo de una espera ajena", () => {
  it("corta lo que no termina y deja pasar lo que sí", async () => {
    await expect(conPlazo(new Promise(() => {}), 20, "no terminó")).rejects.toThrow("no terminó");
    await expect(conPlazo(Promise.resolve(7), 60_000, "no")).resolves.toBe(7);
  });
});

serviceSuite("postgres", ["TEST_DATABASE_URL"], "el turno de las órdenes", () => {
  it("mientras una tiene el turno, la otra falla y su trabajo no corre, ni después", async () => {
    const url = process.env.TEST_DATABASE_URL ?? "";
    const nombre = `verificar-mixto:prueba-${process.pid}-${Math.random()}`;
    let soltar = () => {};
    const barrera = new Promise<void>((resolve) => {
      soltar = resolve;
    });
    let adentro = () => {};
    const entro = new Promise<void>((resolve) => {
      adentro = resolve;
    });
    const primera = conTurno(url, nombre, async () => {
      adentro();
      await barrera;
      return "primera";
    });
    await entro;
    let corridas = 0;
    const segunda = conTurno(url, nombre, async () => (corridas += 1), 200);
    await expect(segunda).rejects.toThrow("sigue corriendo");
    soltar();
    await expect(primera).resolves.toBe("primera");
    // A third that enters the lock proves that the second already went through it without working.
    await withServerLock(url, nombre, async () => {});
    expect(corridas).toBe(0);
    await expect(conTurno(url, nombre, async () => "libre")).resolves.toBe("libre");
  });
});

/** Splits a terminal line into its arguments: spaces and double quotes, nothing more. */
function argumentos(linea: string): string[] {
  return [...linea.matchAll(/(?:"(?:\\.|[^"\\])*"|[^\s"])+/g)].map(([trozo]) =>
    trozo.replace(/"((?:\\.|[^"\\])*)"/g, (_, dentro: string) => dentro.replace(/\\(.)/g, "$1")),
  );
}

describe("la habilidad y su mapa", () => {
  const funciones = join(HABILIDAD, "features");
  const recetas = readdirSync(funciones).flatMap((archivo) =>
    [...readFileSync(join(funciones, archivo), "utf8").matchAll(/`(V manejar [^`]*)`/g)].map(
      (m) => [archivo, m[1] ?? ""] as const,
    ),
  );

  it("el mapa trae recetas que leer", () => {
    expect(recetas.length).toBeGreaterThan(15);
  });

  it.each(recetas)("una receta de %s se puede leer entera: %s", (_archivo, linea) => {
    let resto = argumentos(linea).slice(2);
    while (resto[0] === "--como" || resto[0] === "--telefono") {
      resto = resto.slice(resto[0] === "--como" ? 2 : 1);
    }
    const pasos = leerPasos(resto);
    expect(pasos.length).toBeGreaterThan(0);
    for (const paso of pasos) {
      for (const valor of Object.values(paso.datos)) {
        expect(() => textoBuscado(valor, mensajes)).not.toThrow();
      }
    }
  });

  it("la tabla de pasos de SKILL.md nombra los mismos que entiende el ayudante", () => {
    const habilidad = readFileSync(join(HABILIDAD, "SKILL.md"), "utf8");
    const tabla = [...habilidad.matchAll(/^\| `([\w-]+)` +\|/gm)].map((m) => m[1]);
    expect(tabla.sort()).toEqual([...ACCIONES_CONOCIDAS].sort());
  });
});
