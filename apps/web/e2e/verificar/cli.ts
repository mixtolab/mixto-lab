/**
 * The commands of the `verify-mixto` skill (ADR 0148): bringing up an instance of Mixto Lab of its
 * own from an empty database, handling it as a person and leaving everything as it was. They are
 * called with `.claude/skills/verify-mixto/verify <command>`; the skill says how they are used.
 *
 * The instance is none of the walkthroughs' ones: it has a port the system gives and a database
 * with the name of the copy, so it lives alongside a run of walkthroughs and the instances of other
 * copies. It reuses from the walkthroughs the app variables, the deletion of what the app creates
 * outside its tables and the made-up source.
 */
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { cp } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { setTimeout as esperar } from "node:timers/promises";
import { closeDatabase, createDatabase, type Database, runMigrations } from "@mixto/db";
import { sql } from "drizzle-orm";
import { ADMIN_DATABASE_URL, appEnvironment, type FlowsInstance, flowsDatabaseUrl } from "../env";
import { borrarFuente, crearFuente } from "../fuente";
import { dropReaderStoresIn } from "../limpieza";
import {
  anotarEstado,
  borrarEstado,
  carpetaDeEvidencia,
  carpetaDelEstado,
  carpetaDeProceso,
  conectaAlPuerto,
  detenerLoArrancado,
  ESQUEMA_DEL_ESTADO,
  type Estado,
  git,
  huellaDeFuentes,
  inicioDe,
  lanzarServidor,
  leerEstado,
  losArrancados,
  nombreDeBase,
  nombreDeCopia,
  nombreDeFuente,
  quienEscucha,
  RAIZ,
  sigueSiendo,
} from "./instancia";
import { manejar } from "./manejar";
import { leerPasos, type Mensajes } from "./pasos";
import { conPlazo, conTurno } from "./turno";

const USO = `Uso: .claude/skills/verify-mixto/verify <orden>
  construir                  arma la app de esta rama (pesa: dentro del turno de la máquina)
  arrancar                   instancia propia, desde una base vacía
  diagnostico                solo lectura: ¿es la de esta copia y la de esta rama?
  manejar [--como X] [--telefono] <paso> [+ <paso>]...
  fuente                     crea la base de origen inventada para probar conexiones
  base "<select ...>"        consulta de solo lectura a la base de la instancia
  limpiar                    detiene y borra lo que creó \`arrancar\`; la evidencia queda`;

const SELLO = join(RAIZ, "apps/web/.next/mixto-verificar.json");
const BUILD_ID = join(RAIZ, "apps/web/.next/BUILD_ID");
const SERVIDOR = join(RAIZ, "apps/web/.next/standalone/apps/web/server.js");
const PREFIJO_TEMPORAL = "mixto-verificar-";
/** The source password: made up, and it only opens a schema with made-up data. */
const CLAVE_DE_LA_FUENTE = "clave-inventada-de-verificacion";
const PLAZO_DE_ARRANQUE = 90_000;
const PLAZO_DE_LIMPIEZA = 120_000;

const decir = (texto: string) => process.stdout.write(`${texto}\n`);

/** The Postgres has to be the copy's: without the two variables, the factory one is shared. */
function puertoDePostgres(): string {
  const pedido = process.env.MIXTO_PG_PORT;
  const direccion = process.env.FLOWS_ADMIN_DATABASE_URL;
  if (!pedido || !direccion) {
    throw new Error(
      "faltan MIXTO_PG_PORT (el puerto del Postgres de esta copia) y FLOWS_ADMIN_DATABASE_URL",
    );
  }
  const url = new URL(direccion);
  // The port is written in the address: without it there is no knowing which Postgres it goes to.
  if (!["localhost", "127.0.0.1"].includes(url.hostname) || url.port !== pedido) {
    throw new Error(
      `FLOWS_ADMIN_DATABASE_URL apunta a ${url.hostname}:${url.port}, no al ${pedido} de este equipo`,
    );
  }
  return pedido;
}

function instancia(puerto: number): FlowsInstance {
  const url = `http://localhost:${puerto}`;
  return {
    port: puerto,
    url,
    appUrl: url,
    databaseName: nombreDeBase(RAIZ),
    // Not used: `arrancar` rejects the cache in Redis.
    redisDatabase: 0,
    mail: false,
    oidc: false,
    desktop: false,
    testConnectors: false,
    serverless: false,
    // The made-up source lives in the same Postgres as the instance database (ADR 0121).
    reachDatabase: true,
    // With `ENABLE_TEST_WIDGETS=1` in the terminal, to verify the viewer (ADR 0166). If not, as
    // from the factory.
    testWidgets: process.env.ENABLE_TEST_WIDGETS === "1",
    // The production image network: the test one belongs only to the walkthroughs (ADR 0212).
    testImageOrigin: false,
  };
}

/** Before touching Postgres it is checked that it is the copy's, not the factory shared one. */
const enMiTurno = <T>(trabajo: () => Promise<T>) => {
  puertoDePostgres();
  return conTurno(ADMIN_DATABASE_URL, `verificar-mixto:${nombreDeCopia(RAIZ)}`, trabajo);
};

async function conBase<T>(url: string, usar: (db: Database) => Promise<T>): Promise<T> {
  const db = createDatabase(url, { poolMax: 1 });
  try {
    return await usar(db);
  } finally {
    await closeDatabase(db);
  }
}

async function existeEnElServidor(clase: "base" | "rol", nombre: string): Promise<boolean> {
  return conBase(ADMIN_DATABASE_URL, async (admin) => {
    const consulta =
      clase === "base"
        ? sql`select 1 from pg_database where datname = ${nombre}`
        : sql`select 1 from pg_roles where rolname = ${nombre}`;
    return (await admin.execute(consulta)).rows.length > 0;
  });
}

const leerSiHay = (archivo: string) =>
  existsSync(archivo) ? readFileSync(archivo, "utf8").trim() : null;

interface Sello {
  huella: string;
  buildId: string;
}

function leerSello(): Sello | null {
  const texto = leerSiHay(SELLO);
  if (texto === null) return null;
  const leido: unknown = JSON.parse(texto);
  if (typeof leido !== "object" || leido === null) return null;
  const huella: unknown = Reflect.get(leido, "huella");
  const buildId: unknown = Reflect.get(leido, "buildId");
  return typeof huella === "string" && typeof buildId === "string" ? { huella, buildId } : null;
}

function construir(): void {
  const estado = leerEstado(RAIZ);
  if (estado !== null && losArrancados(estado.temporal).length > 0) {
    throw new Error("hay una instancia andando sobre esta build: primero `limpiar`");
  }
  const antes = huellaDeFuentes(RAIZ);
  rmSync(SELLO, { force: true });
  const hecho = spawnSync("pnpm", ["build"], { cwd: RAIZ, stdio: "inherit", timeout: 900_000 });
  if (hecho.status !== 0) throw new Error("`pnpm build` falló");
  if (huellaDeFuentes(RAIZ) !== antes) {
    throw new Error("las fuentes cambiaron mientras se armaba la app: vuelve a `construir`");
  }
  const buildId = leerSiHay(BUILD_ID);
  if (buildId === null) throw new Error(`la build no dejó ${BUILD_ID}`);
  writeFileSync(SELLO, JSON.stringify({ huella: antes, buildId }));
  decir(`construida: build ${buildId}, huella ${antes.slice(0, 12)}`);
}

function puertoLibre(): Promise<number> {
  return new Promise((resolve, reject) => {
    const servidor = createServer();
    servidor.on("error", reject);
    servidor.listen(0, "localhost", () => {
      const direccion = servidor.address();
      servidor.close(() => {
        if (typeof direccion === "object" && direccion !== null) resolve(direccion.port);
        else reject(new Error("el sistema no dio un puerto libre"));
      });
    });
  });
}

async function pedir(url: string): Promise<{ codigo: number; cuerpo: string } | null> {
  try {
    const respuesta = await fetch(url, { signal: AbortSignal.timeout(10_000) });
    return { codigo: respuesta.status, cuerpo: await respuesta.text() };
  } catch {
    return null;
  }
}

const registroDelServidor = (estado: Estado) => join(estado.temporal, "servidor.log");

async function arrancar(): Promise<void> {
  const pgPuerto = puertoDePostgres();
  if (process.env.FLOWS_CACHE_DRIVER === "redis") {
    throw new Error("la instancia de verificación no reparte bases de Redis: quita la variable");
  }
  const previo = leerEstado(RAIZ);
  if (previo !== null) {
    throw new Error(
      `ya hay una instancia anotada (puerto ${previo.puerto}): míralo con \`diagnostico\` y ciérrala con \`limpiar\``,
    );
  }
  const sello = leerSello();
  const huella = huellaDeFuentes(RAIZ);
  if (sello === null || sello.huella !== huella || sello.buildId !== leerSiHay(BUILD_ID)) {
    throw new Error("la app armada no es la de las fuentes de ahora: corre `construir`");
  }
  const base = nombreDeBase(RAIZ);
  if (await existeEnElServidor("base", base)) {
    // Without noted state there is no knowing whose it is or whether someone uses it: it is not
    // deleted.
    throw new Error(`la base ${base} ya existe y no hay estado que diga de quién es: no la toco`);
  }

  const evidencias = carpetaDeEvidencia(RAIZ);
  mkdirSync(evidencias, { recursive: true });
  const hora = new Date().toISOString().replace(/[:.]/g, "-");
  const puerto = await puertoLibre();
  const estado: Estado = {
    esquema: ESQUEMA_DEL_ESTADO,
    copia: RAIZ,
    puerto,
    puertoDePostgres: pgPuerto,
    base,
    fuente: null,
    temporal: mkdtempSync(join(tmpdir(), PREFIJO_TEMPORAL)),
    evidencia: mkdtempSync(join(evidencias, `${hora}-`)),
    commit: git(RAIZ, "rev-parse", "HEAD").trim(),
    huella,
    buildId: sello.buildId,
    servidor: null,
    lista: false,
  };
  // It is noted before creating anything: a start cut here is undone by `limpiar`.
  anotarEstado(RAIZ, estado);
  try {
    await levantar(estado);
  } catch (error) {
    const registro = leerSiHay(registroDelServidor(estado));
    if (registro) process.stderr.write(`${registro.split("\n").slice(-20).join("\n")}\n`);
    await deshacer(estado);
    throw error;
  }
}

async function levantar(estado: Estado): Promise<void> {
  const cual = instancia(estado.puerto);
  await conBase(ADMIN_DATABASE_URL, (admin) =>
    admin.execute(sql`create database ${sql.identifier(cual.databaseName)}`),
  );
  await conBase(flowsDatabaseUrl(cual), runMigrations);
  const web = join(RAIZ, "apps/web");
  // The standalone output does not bring the static files: they are copied beside it, as on
  // deploying.
  await cp(join(web, ".next/static"), join(web, ".next/standalone/apps/web/.next/static"), {
    recursive: true,
  });
  const archivos = join(estado.temporal, "archivos");
  mkdirSync(archivos);
  const app = lanzarServidor(estado.temporal, [SERVIDOR], {
    cwd: web,
    env: {
      ...process.env,
      ...appEnvironment(archivos, cual),
      PORT: String(estado.puerto),
      HOSTNAME: "localhost",
    },
  });
  const inicio = app.pid === undefined ? null : inicioDe(app.pid);
  if (app.pid === undefined || inicio === null) throw new Error("el servidor no llegó a arrancar");
  estado.servidor = { pid: app.pid, inicio };
  anotarEstado(RAIZ, estado);

  const hasta = performance.now() + PLAZO_DE_ARRANQUE;
  while (performance.now() < hasta) {
    if (!sigueSiendo(estado.servidor)) throw new Error("el servidor se cerró al arrancar");
    // Someone responding is not enough: the one listening has to be the process that was started.
    if (quienEscucha(estado.puerto).includes(estado.servidor.pid)) {
      const salud = await pedir(`${cual.url}/api/health`);
      const entrada = await pedir(`${cual.url}/login`);
      if (salud?.codigo === 200 && entrada?.codigo === 200) {
        estado.lista = true;
        anotarEstado(RAIZ, estado);
        appendFileSync(
          join(estado.evidencia, "registro.md"),
          `# Verificación de Mixto Lab\n\ncommit ${estado.commit}, build ${estado.buildId}\n`,
        );
        decir(`lista: ${cual.url} (base vacía: ${cual.databaseName})`);
        decir(`evidencia: ${estado.evidencia}`);
        return;
      }
    }
    await esperar(500);
  }
  throw new Error(`la instancia no quedó usable en ${PLAZO_DE_ARRANQUE / 1000} segundos`);
}

/**
 * How many sessions Postgres has open on the instance database. It is asked from the administration
 * database, right after the app responded: the question itself does not count. Reading the process
 * environment does not work: in the real server, `ps` does not show its `DATABASE_URL`.
 */
async function sesionesEn(base: string): Promise<number> {
  return conBase(ADMIN_DATABASE_URL, async (admin) => {
    const hechas = await admin.execute<{ cuantas: number }>(
      sql`select count(*)::int as cuantas from pg_stat_activity where datname = ${base}`,
    );
    return hechas.rows[0]?.cuantas ?? 0;
  });
}

async function diagnostico(): Promise<boolean> {
  const pgPuerto = puertoDePostgres();
  const estado = leerEstado(RAIZ);
  if (estado === null) {
    decir("FALLA no hay ninguna instancia anotada para esta copia: `arrancar`");
    return false;
  }
  const cual = instancia(estado.puerto);
  const { servidor } = estado;
  const vivo = servidor !== null && sigueSiendo(servidor);
  const salud = await pedir(`${cual.url}/api/health`);
  const entrada = await pedir(`${cual.url}/login`);
  const sesiones = await sesionesEn(cual.databaseName);
  const llega = vivo && conectaAlPuerto(servidor.pid, Number(pgPuerto));
  const huella = huellaDeFuentes(RAIZ);
  const commit = git(RAIZ, "rev-parse", "HEAD").trim();
  const duenos = quienEscucha(estado.puerto);
  const carpeta = vivo ? carpetaDeProceso(servidor.pid) : null;
  const comprobaciones: [boolean, string][] = [
    [estado.lista && estado.copia === RAIZ, "el arranque terminó y es de esta copia"],
    [vivo, `el servidor anotado sigue vivo (pid ${servidor?.pid ?? "ninguno"})`],
    [
      vivo && duenos.length === 1 && duenos[0] === servidor.pid,
      `el puerto ${estado.puerto} lo escucha solo ese proceso (${duenos.join(", ") || "nadie"})`,
    ],
    [carpeta?.startsWith(`${RAIZ}/`) === true, `corre desde esta copia (${carpeta ?? "?"})`],
    [salud?.codigo === 200, `responde: /api/health dio ${salud?.codigo ?? "nada"}`],
    [estado.puertoDePostgres === pgPuerto, `usa el Postgres de la copia (puerto ${pgPuerto})`],
    [llega, `ese proceso tiene una conexión abierta al ${pgPuerto}`],
    [sesiones > 0, `su base, ${cual.databaseName}, tiene ${sesiones} sesión(es) abierta(s)`],
    [estado.commit === commit, `se armó en el commit de ahora (${commit.slice(0, 7)})`],
    [estado.huella === huella, "las fuentes no cambiaron desde que se armó"],
    [
      leerSiHay(BUILD_ID) === estado.buildId && entrada?.cuerpo.includes(estado.buildId) === true,
      `sirve la build anotada (${estado.buildId})`,
    ],
  ];
  for (const [bien, que] of comprobaciones) decir(`${bien ? "bien " : "FALLA"} ${que}`);
  const sana = comprobaciones.every(([bien]) => bien);
  decir(sana ? "SANA: se puede manejar" : "NO SIRVE: `limpiar`, `construir` y `arrancar`");
  return sana;
}

function instanciaLista(): Estado {
  const estado = leerEstado(RAIZ);
  if (!estado?.lista || !estado.servidor || !sigueSiendo(estado.servidor)) {
    throw new Error("no hay una instancia andando de esta copia: `diagnostico`");
  }
  if (estado.puertoDePostgres !== puertoDePostgres()) {
    throw new Error(`la instancia usa el Postgres del puerto ${estado.puertoDePostgres}`);
  }
  return estado;
}

async function crearLaFuente(): Promise<void> {
  const estado = instanciaLista();
  const nombre = nombreDeFuente(RAIZ);
  if (estado.fuente === null) {
    if (await existeEnElServidor("rol", nombre)) {
      throw new Error(`la cuenta ${nombre} ya existe y no está anotada aquí: no la toco`);
    }
    // Noted before creating it: what is left halfway is deleted by `limpiar`.
    estado.fuente = nombre;
    anotarEstado(RAIZ, estado);
    await crearFuente(
      { nombre, clave: CLAVE_DE_LA_FUENTE },
      {
        pedidos_de_prueba:
          "select n as id, 'Cliente inventado ' || n as nombre, n * 10 as monto from generate_series(1, 12) n",
      },
    );
  }
  const servidor = new URL(ADMIN_DATABASE_URL);
  decir(`Fuente inventada (tabla pedidos_de_prueba, 12 filas), para el formulario de conexión:
  Servidor    ${servidor.hostname}
  Puerto      ${servidor.port}
  Base        ${decodeURIComponent(servidor.pathname.slice(1)) || "postgres"}
  Usuario     ${nombre}
  Contraseña  ${CLAVE_DE_LA_FUENTE}
  Cifrado     desactivado`);
}

async function consultar(consulta: string): Promise<void> {
  const estado = instanciaLista();
  const filas = await conBase(flowsDatabaseUrl(instancia(estado.puerto)), async (db) => {
    const cliente = await db.$client.connect();
    try {
      await cliente.query("begin transaction read only");
      // Through the extended protocol goes a single statement: one cannot close the transaction and
      // go on.
      const orden: { text: string; queryMode: string } = { text: consulta, queryMode: "extended" };
      const resultado = await cliente.query(orden);
      await cliente.query("rollback");
      return resultado.rows;
    } finally {
      cliente.release(true);
    }
  });
  const texto = `- base ${consulta}\n  ${filas.length} fila(s): ${JSON.stringify(filas.slice(0, 50))}`;
  appendFileSync(join(estado.evidencia, "registro.md"), `${texto}\n`);
  decir(texto);
}

/** Undoes what the state notes. It can be repeated; the evidence is not touched. */
async function deshacer(estado: Estado): Promise<void> {
  await detenerLoArrancado(estado, decir);
  const registro = registroDelServidor(estado);
  if (existsSync(registro)) copyFileSync(registro, join(estado.evidencia, "servidor.log"));
  const cual = instancia(estado.puerto);
  if (cual.databaseName !== estado.base) {
    throw new Error(`el estado anota la base ${estado.base}, que no es la de esta copia: no sigo`);
  }
  if (await existeEnElServidor("base", cual.databaseName)) {
    // That cleanup waits for the lock of the walkthroughs' cleanups, which has no deadline.
    await conPlazo(
      dropReaderStoresIn(flowsDatabaseUrl(cual), appEnvironment("", cual).AUTH_SECRET ?? ""),
      PLAZO_DE_LIMPIEZA,
      "el borrado de lo que la app creó fuera de sus tablas no terminó: vuelve a `limpiar`",
    );
    // Without `force`: if someone else is connected, it fails and says so, their session is not
    // cut.
    await conBase(ADMIN_DATABASE_URL, (admin) =>
      admin.execute(sql`drop database ${sql.identifier(cual.databaseName)}`),
    );
  }
  if (estado.fuente !== null) {
    await borrarFuente({ nombre: estado.fuente, clave: CLAVE_DE_LA_FUENTE });
  }
  if (!basename(estado.temporal).startsWith(PREFIJO_TEMPORAL) || dirname(estado.temporal) === "/") {
    throw new Error(`${estado.temporal} no es una carpeta de verificación: no se borra`);
  }
  rmSync(estado.temporal, { recursive: true, force: true });

  const quedan = [
    (await existeEnElServidor("base", cual.databaseName)) ? `la base ${cual.databaseName}` : null,
    estado.fuente !== null && (await existeEnElServidor("rol", estado.fuente))
      ? `la cuenta ${estado.fuente}`
      : null,
    existsSync(estado.temporal) ? estado.temporal : null,
  ].filter((queda) => queda !== null);
  if (quedan.length > 0) throw new Error(`quedó sin borrar: ${quedan.join(", ")}`);
  borrarEstado(RAIZ);
  rmSync(carpetaDelEstado(RAIZ), { recursive: true, force: true });
  decir(`limpio: sin el proceso, sin la base ${cual.databaseName}, sin la fuente ni temporales`);
  decir(`la evidencia sigue en ${estado.evidencia}`);
}

async function limpiar(): Promise<void> {
  const pgPuerto = puertoDePostgres();
  const estado = leerEstado(RAIZ);
  if (estado === null) {
    decir("no hay ninguna instancia anotada para esta copia: no se toca nada");
    return;
  }
  if (estado.puertoDePostgres !== pgPuerto) {
    throw new Error(`la instancia usa el Postgres del puerto ${estado.puertoDePostgres}`);
  }
  await deshacer(estado);
}

function pedidoDeManejar(argumentos: string[]) {
  let como = "persona";
  let telefono = false;
  let i = 0;
  for (; i < argumentos.length; i += 1) {
    if (argumentos[i] === "--telefono") telefono = true;
    else if (argumentos[i] === "--como") {
      como = argumentos[i + 1] ?? "";
      i += 1;
    } else break;
  }
  return { como, telefono, pasos: leerPasos(argumentos.slice(i)) };
}

async function principal([orden, ...argumentos]: string[]): Promise<number> {
  if (orden === "construir") await enMiTurno(async () => construir());
  else if (orden === "arrancar") await enMiTurno(arrancar);
  else if (orden === "diagnostico") return (await diagnostico()) ? 0 : 1;
  else if (orden === "limpiar") await enMiTurno(limpiar);
  else if (orden === "fuente") await enMiTurno(crearLaFuente);
  else if (orden === "base" && argumentos[0]) {
    await consultar(argumentos[0]);
  } else if (orden === "manejar") {
    const pedido = pedidoDeManejar(argumentos);
    const mensajes = JSON.parse(
      readFileSync(join(RAIZ, "apps/web/messages/es.json"), "utf8"),
    ) as Mensajes;
    await enMiTurno(() => manejar({ ...pedido, estado: instanciaLista(), mensajes }));
  } else {
    decir(USO);
    return 2;
  }
  return 0;
}

try {
  process.exit(await principal(process.argv.slice(2)));
} catch (error) {
  process.stderr.write(`verificar: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
}
