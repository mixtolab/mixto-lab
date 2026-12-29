// Cómo corre la compuerta las herramientas de prueba (ADR 0119): con sus banderas, no con las
// del PR, con un tope de tiempo duro que solo es una red contra un cuelgue, y de a varios
// paquetes a la vez como lo hace turbo.
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
  rmSync,
  statSync,
} from "node:fs";
import { constants, tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { RAICES_DE_PAQUETES } from "./lado-de-pruebas.mjs";
import { recogerRastro } from "./rastro.mjs";
import { VARIABLE_DEL_REPORTE } from "./reportero.mjs";

/**
 * Un ajuste que las pruebas de la compuerta cambian por una variable de entorno (la compuerta de un
 * control no la usa). Se lee por nombre para que quede en un solo lugar.
 */
export function ajuste(nombre, defecto) {
  return process.env[nombre] ?? defecto;
}

/** El tope por paquete: holgado a propósito, es una red contra un cuelgue y no un plazo de prueba. */
export const LIMITE_POR_PAQUETE_MS = Number(ajuste("COMPUERTA_LIMITE_MS", String(15 * 60 * 1000)));

/** Lo máximo que el corte de un comando espera a que se recoja su rastro. */
const PLAZO_DE_ALVENCER_MS = Number(ajuste("COMPUERTA_ALVENCER_MS", "30000"));

/** La variable por la que un comando sabe dónde avisar que está colgado (solo con la costura). */
export const VARIABLE_DEL_AVISO = "COMPUERTA_AVISO";
/** Cada cuánto se mira si el comando avisó. No es un plazo: no decide nada. */
const PASO_DEL_AVISO_MS = 50;

/**
 * La costura de las pruebas de la compuerta (ADR 0170). Una prueba que cuelga un comando
 * a propósito no puede esperar a que un tope corto lo corte: el mismo tope cortaría lo que no está
 * colgado en una máquina cargada. Con `COMPUERTA_CORTE_POR_AVISO=<carpeta>`, cada corrida y cada
 * listado de vitest recibe en `COMPUERTA_AVISO` un archivo propio dentro de ella, y crearlo corta ese
 * comando igual que su tope. Sin la variable (la compuerta de un control) no hay aviso: solo el
 * tope. Un aviso solo puede cortar antes, y un comando cortado es rojo o pide declararse.
 */
export function nuevoAviso() {
  const carpeta = ajuste("COMPUERTA_CORTE_POR_AVISO", "");
  return carpeta === "" ? null : join(carpeta, randomUUID());
}

/**
 * Cómo terminó un comando que no dejó lo que tenía que dejar: no arrancó, lo mató una señal o salió
 * con un código. Un shell o un envoltorio cuyo hijo muere por una señal sale con 128 más su número
 * y sin señal propia: se dice, porque es la única huella de la señal.
 */
export function comoTermino({ codigo, senal, noArranco }) {
  if (noArranco !== null) return `no arrancó: ${noArranco}`;
  if (senal !== null) return `lo mató la señal ${senal}, sin código de salida`;
  const delHijo = Object.entries(constants.signals).find(([, n]) => n === codigo - 128)?.[0];
  const pista =
    delHijo === undefined
      ? ""
      : ` (así sale un shell o un envoltorio cuando su hijo muere con ${delHijo})`;
  return `salió con ${codigo}, sin señal${pista}`;
}

/** Lo que la compuerta lanzó y todavía no terminó. */
const vivos = new Set();
/** La carpeta de las salidas de lo que se lanza; se crea al primer uso y se borra al salir. */
let carpetaDeSalidas = null;
let numeroDeSalida = 0;
/** Cuánto de la salida de un comando se guarda para mostrar: el final. */
const TOPE_DE_SALIDA = 2_000_000;

function archivoDeSalida() {
  if (carpetaDeSalidas === null) {
    carpetaDeSalidas = mkdtempSync(join(tmpdir(), "compuerta-salidas-"));
    // La carpeta se borra al salir el proceso que la creó, sea la compuerta o quien use `correr`.
    process.once("exit", borrarSalidas);
  }
  numeroDeSalida += 1;
  return join(carpetaDeSalidas, `salida-${numeroDeSalida}.txt`);
}

function borrarSalidas() {
  if (carpetaDeSalidas !== null) rmSync(carpetaDeSalidas, { recursive: true, force: true });
  carpetaDeSalidas = null;
}

function leerFinal(archivo) {
  const tamano = statSync(archivo).size;
  const largo = Math.min(tamano, TOPE_DE_SALIDA);
  const trozo = Buffer.alloc(largo);
  const fd = openSync(archivo, "r");
  try {
    readSync(fd, trozo, 0, largo, tamano - largo);
  } finally {
    closeSync(fd);
  }
  return trozo.toString("utf8");
}

function matarGrupo(hijo) {
  try {
    process.kill(-hijo.pid, "SIGKILL");
  } catch {
    // ya había terminado
  }
  hijo.alMatar?.();
}

/**
 * Mata lo que la compuerta lanzó y sigue corriendo, y borra sus salidas. Es para cuando la cortan
 * (una señal): sin esto, las pruebas siguen corriendo solas contra un árbol que el control ya borró.
 * Solo toca procesos propios que todavía no terminaron, así que su número no pudo pasar a otro.
 */
export function cortarTodo() {
  for (const hijo of vivos) matarGrupo(hijo);
  vivos.clear();
  borrarSalidas();
}

/**
 * Corre un comando y espera a que termine. Su salida va a un archivo y no a una tubería: una
 * tubería queda abierta mientras la tenga cualquier proceso que el comando haya dejado suelto, y
 * esperar a que se cierre es esperar a ese proceso (sin plazo, si se quedó colgado). Aquí se espera
 * solo al comando. El tope mata el grupo de procesos que se lanzó aquí, y solo mientras el comando
 * no terminó: después su número de grupo puede ser de otro.
 *
 * Si se pasa `alVencer`, al pasar el tope se la llama ANTES de matar, con `{ pid, salida }` (el
 * número del grupo y el final de la salida hasta ese momento). Devuelve el rastro que dejó, y el
 * resultado lo trae en `rastro`. No es una espera sin plazo: `alVencer` tiene que acotarse sola. Si
 * el comando termina por su cuenta mientras tanto, no se venció: vale su resultado, el rastro se
 * descarta (`alDescartar`) y no se mata nada, porque su número de grupo ya podría ser de otro.
 *
 * Con `aviso` (ver `nuevoAviso`), el comando recibe esa ruta en `COMPUERTA_AVISO` y que aparezca el
 * archivo lo vence igual que el tope; el resultado dice `porAviso`.
 *
 * El resultado trae además cómo terminó: `senal` (la que mató al comando, o `null`), `noArranco`
 * (por qué no se pudo lanzar, o `null`) y `pid`, el número de su grupo.
 *
 * Con `salidaEn`, la salida entera va a ese archivo y queda ahí: es de quien la pidió, que decide si
 * la guarda (ADR 0206). Sin él, va a la carpeta de salidas y se borra apenas se lee.
 */
export function correr(
  orden,
  args,
  {
    cwd,
    env,
    limiteMs = LIMITE_POR_PAQUETE_MS,
    alMatar,
    alVencer,
    alDescartar,
    plazoAlVencerMs = PLAZO_DE_ALVENCER_MS,
    aviso = null,
    salidaEn = null,
  },
) {
  return new Promise((resolver) => {
    const archivo = salidaEn ?? archivoDeSalida();
    const fd = openSync(archivo, "w");
    let hijo;
    let vencido = false;
    let terminado = false;
    let reloj = null;
    let mirandoElAviso = null;
    let porAviso = false;
    let rastro = null;
    // Mientras se recoge el rastro, un comando que termina solo no entrega su resultado todavía: se
    // espera a que la recolección acabe (tiene su plazo) para que el rastro que sobre se descarte
    // antes de seguir, y no después.
    let recogiendo = false;
    let guardado = null;
    const dejarDeEsperar = () => {
      clearTimeout(reloj);
      clearInterval(mirandoElAviso);
    };
    const terminar = (codigo, { senal = null, noArranco = null } = {}) => {
      if (terminado) return;
      terminado = true;
      dejarDeEsperar();
      vivos.delete(hijo);
      closeSync(fd);
      let salida = "";
      try {
        salida = leerFinal(archivo);
      } catch {
        // la carpeta de salidas se borró porque cortaron la compuerta
      }
      if (salidaEn === null) rmSync(archivo, { force: true });
      const resultado = {
        codigo,
        senal,
        noArranco,
        pid: hijo?.pid ?? null,
        salida: salida + (noArranco ?? ""),
        vencido,
        porAviso,
        rastro,
        limiteMs,
      };
      if (recogiendo) guardado = resultado;
      else resolver(resultado);
    };
    try {
      hijo = spawn(orden, args, {
        cwd,
        env: aviso === null ? env : { ...env, [VARIABLE_DEL_AVISO]: aviso },
        detached: true,
        stdio: ["ignore", fd, fd],
      });
    } catch (error) {
      terminar(1, { noArranco: String(error) });
      return;
    }
    hijo.alMatar = alMatar;
    vivos.add(hijo);
    const vencer = async () => {
      // Una sola vez: lo corta el tope o el aviso, lo que llegue primero.
      dejarDeEsperar();
      if (alVencer !== undefined) {
        let salida = "";
        try {
          salida = leerFinal(archivo);
        } catch {
          // sin salida que guardar
        }
        recogiendo = true;
        // `alVencer` se acota solo, pero si se colgara igual (un disco que no contesta), el corte no
        // la espera más de `plazoAlVencerMs`: lo que llegue después se descarta.
        const recogida = Promise.resolve()
          .then(() => alVencer({ pid: hijo.pid, salida }))
          .catch(() => null);
        let plazo = null;
        const sinRespuesta = Symbol("sin respuesta");
        const resultado = await Promise.race([
          recogida,
          new Promise((resolverPlazo) => {
            plazo = setTimeout(() => resolverPlazo(sinRespuesta), plazoAlVencerMs);
          }),
        ]);
        clearTimeout(plazo);
        recogiendo = false;
        if (resultado === sinRespuesta) {
          recogida.then((tarde) => {
            if (tarde !== null) alDescartar?.(tarde);
          });
        } else {
          rastro = resultado;
        }
        // Mientras se recogía pudo terminar solo, o cortarse la compuerta: ya no hay a quién matar.
        if (terminado) {
          if (rastro !== null) alDescartar?.(rastro);
          rastro = null;
          if (guardado !== null) resolver({ ...guardado, rastro: null });
          return;
        }
      }
      vencido = true;
      matarGrupo(hijo);
    };
    reloj = setTimeout(vencer, limiteMs);
    if (aviso !== null) {
      mirandoElAviso = setInterval(() => {
        if (!existsSync(aviso)) return;
        porAviso = true;
        vencer();
      }, PASO_DEL_AVISO_MS);
    }
    hijo.on("exit", (codigo, senal) => {
      if (vigia !== null) vigia.terminados += 1;
      if (vigia !== null && !vencido) anotarGrupo(hijo.pid, [orden, ...args].join(" "));
      terminar(codigo ?? 1, { senal });
    });
    hijo.on("error", (error) => terminar(1, { noArranco: String(error) }));
  });
}

/** Quien está mirando qué queda de cada comando (K3). Uno a la vez. */
let vigia = null;

/**
 * Desde aquí, cada comando que termina deja anotados los procesos que siguen en su grupo: son
 * suyos, y se anotan en ese momento porque más tarde el número del grupo podría ser de otro.
 * `detener()` devuelve `{ vivos: [{ pid, grupo, de }], errores, terminados }`; `terminados` cuenta
 * los comandos que terminaron mientras se miraba: con cero, no hubo corrida que mirar.
 */
export function vigilarGrupos() {
  const anotado = { vivos: [], errores: [], terminados: 0 };
  vigia = anotado;
  return {
    detener() {
      if (vigia === anotado) vigia = null;
      return anotado;
    },
  };
}

function anotarGrupo(grupo, de) {
  const r = spawnSync(ajuste("COMPUERTA_PS", "ps"), ["-axww", "-o", "pid=,pgid="], {
    encoding: "utf8",
    timeout: 15_000,
    killSignal: "SIGKILL",
    maxBuffer: 16 * 1024 * 1024,
  });
  if (r.error || r.status !== 0 || r.stdout.trim() === "") {
    vigia.errores.push(`ps no respondió al terminar \`${de}\``);
    return;
  }
  for (const linea of r.stdout.split("\n")) {
    const [pid, suGrupo] = linea.trim().split(/\s+/).map(Number);
    if (suGrupo === grupo) vigia.vivos.push({ pid, grupo, de });
  }
}

/** Una lista de trabajos que corre con un máximo a la vez. */
export async function enParalelo(trabajos, maximo) {
  const resultados = new Array(trabajos.length);
  let siguiente = 0;
  const obreros = Array.from({ length: Math.min(maximo, trabajos.length) }, async () => {
    while (siguiente < trabajos.length) {
      const mio = siguiente++;
      resultados[mio] = await trabajos[mio]();
    }
  });
  await Promise.all(obreros);
  return resultados;
}

export const PARALELO = Number(ajuste("COMPUERTA_PARALELO", "4"));

function vitestBin(arbol) {
  return ajuste("COMPUERTA_VITEST", join(arbol, "node_modules", ".bin", "vitest"));
}

/** Los paquetes del árbol que corren vitest: su `scripts.test` lo nombra. */
export function paquetesConVitest(arbol) {
  const paquetes = [];
  for (const raiz of RAICES_DE_PAQUETES) {
    const carpeta = join(arbol, raiz);
    if (!existsSync(carpeta)) continue;
    for (const nombre of readdirNombres(carpeta)) {
      const manifiesto = join(carpeta, nombre, "package.json");
      if (!existsSync(manifiesto)) continue;
      const prueba = JSON.parse(readFileSync(manifiesto, "utf8")).scripts?.test ?? "";
      if (/\bvitest\b/.test(prueba)) paquetes.push(`${raiz}/${nombre}`);
    }
  }
  return paquetes.sort();
}

function readdirNombres(carpeta) {
  return readdirSync(carpeta, { withFileTypes: true })
    .filter((entrada) => entrada.isDirectory())
    .map((entrada) => entrada.name);
}

/** El tope para listar las pruebas de un paquete sin correrlas. */
const LIMITE_DE_LISTA_MS = 5 * 60 * 1000;

/** Lo que el script `test` del paquete corre antes de vitest (por ejemplo, generar la lista de conectores). */
export async function pasosPrevios(arbol, paquete, env) {
  const manifiesto = join(arbol, paquete, "package.json");
  const prueba = JSON.parse(readFileSync(manifiesto, "utf8")).scripts?.test ?? "";
  const previos = prueba
    .split("&&")
    .map((paso) => paso.trim())
    .filter((paso) => paso !== "" && !/^vitest\b/.test(paso));
  for (const paso of previos) {
    const r = await correr("sh", ["-c", paso], {
      cwd: join(arbol, paquete),
      env,
      limiteMs: 120_000,
    });
    if (r.codigo !== 0)
      return `El paso previo «${paso}» de ${paquete} falló (${comoTermino(r)}):\n${r.salida.slice(-1500)}`;
  }
  return null;
}

/** Borra el archivo de un rastro que no hizo falta (el comando terminó solo mientras se recogía). */
function descartarRastro(rastro) {
  if (rastro?.ruta) rmSync(rastro.ruta, { force: true });
}

/** Lo que pasa a vencerse un vitest de un paquete: guarda su rastro, antes de que lo maten. */
function alVencerVitest({ arbol, paquete, fase, env, limiteMs, comando, reporte = null }) {
  return ({ pid, salida }) =>
    recogerRastro({ correr, arbol, paquete, fase, comando, limiteMs, pid, salida, env, reporte });
}

/** El resultado de un paquete que pasó su tope: no tiene pruebas, y no es un `problema` más. */
function noTermino({ paquete, fase, r }) {
  return {
    paquete,
    fase,
    limiteMs: r.limiteMs,
    porAviso: r.porAviso,
    rastro: r.rastro?.ruta ?? null,
    motivoSinRastro: r.rastro === null ? "no se recogió" : (r.rastro.motivo ?? null),
    avisos: r.rastro?.avisos ?? [],
  };
}

/**
 * El vitest de un paquete terminó solo y sin informe: se murió o no arrancó. Dice cómo terminó (con
 * su código y su señal) y guarda un rastro, con los procesos que queden en su grupo y lo que dijo la
 * base: sin eso solo se veían sus pruebas como desaparecidas. Devuelve el
 * `problema`, cuya primera línea lleva la causa; debajo van los avisos de la recolección y el final
 * de la salida.
 */
async function sinInforme({ que, arbol, paquete, fase, comando, env, reporte = null, r }) {
  const fin = comoTermino(r);
  const rastro = await recogerRastro({
    correr,
    arbol,
    paquete,
    fase,
    comando,
    fin,
    pid: r.pid,
    salida: r.salida,
    env,
    reporte,
  });
  const donde = rastro.ruta ? `rastro: ${rastro.ruta}` : `sin rastro (${rastro.motivo})`;
  return [`${paquete}: ${que} (${fin}; ${donde}):`, ...rastro.avisos, r.salida.slice(-1500)].join(
    "\n",
  );
}

/**
 * Corre vitest en un paquete con las banderas de la compuerta y lee su informe JSON.
 * Devuelve `{ pruebas, archivosFallidos, problema, salidas }` (`salidas`: las rutas de su informe, su
 * reporte y su salida cruda, que viven en `carpetaSalida`); si el paquete pasa su tope, devuelve además
 * `noTermino` (con la ruta de su rastro) y ningún `problema`: no es una falla de una prueba. Si
 * terminó solo y sin informe, devuelve `sinInforme: true` y el `problema` dice cómo terminó.
 */
export async function correrVitest({
  arbol,
  paquete,
  archivos = [],
  carpetaSalida,
  env,
  exigirAserciones = true,
  fase = "P",
  conLugar = false,
  tramo = null,
  limiteMs = LIMITE_POR_PAQUETE_MS,
}) {
  mkdirSync(carpetaSalida, { recursive: true });
  // `tramo` (`2/5`): only that slice of the files of the package, split by vitest itself (ADR 0301).
  const deTramo = tramo === null ? "" : `-${tramo.replace("/", "de")}`;
  const nombre = `${paquete.replaceAll("/", "_")}-${archivos.length}${deTramo}`;
  const json = join(carpetaSalida, `${nombre}.json`);
  const reporte = join(carpetaSalida, `${nombre}.reporte`);
  // La salida cruda de vitest queda junto a su informe: si el paquete cae, se guarda con él (ADR 0206).
  const cruda = join(carpetaSalida, `${nombre}.salida.txt`);
  const salidas = [json, reporte, cruda];
  const sinNada = { pruebas: [], archivosFallidos: [], apagadas: [], salidas };
  const previo = await pasosPrevios(arbol, paquete, env);
  if (previo !== null) return { ...sinNada, problema: previo };
  const bin = vitestBin(arbol);
  const comando = `vitest run ${archivos.join(" ")}`.trim();
  const r = await correr(
    bin,
    [
      "run",
      "--reporter=json",
      `--reporter=${REPORTERO}`,
      `--outputFile=${json}`,
      ...(exigirAserciones ? ["--expect.requireAssertions=true"] : []),
      "--allowOnly=false",
      "--retry=0",
      ...(conLugar ? ["--includeTaskLocation"] : []),
      ...(tramo === null ? [] : [`--shard=${tramo}`]),
      ...archivos,
    ],
    {
      cwd: join(arbol, paquete),
      env: { ...env, [VARIABLE_DEL_REPORTE]: reporte },
      limiteMs,
      aviso: nuevoAviso(),
      alVencer: alVencerVitest({ arbol, paquete, fase, env, limiteMs, reporte, comando }),
      alDescartar: descartarRastro,
      salidaEn: cruda,
    },
  );
  if (r.vencido) {
    return { ...sinNada, problema: null, noTermino: noTermino({ paquete, fase, r }) };
  }
  if (!existsSync(json)) {
    const que = `vitest no dejó informe en la fase ${fase}`;
    return {
      ...sinNada,
      sinInforme: true,
      problema: await sinInforme({ que, arbol, paquete, fase, comando, env, reporte, r }),
    };
  }
  let leido;
  let apagadas;
  try {
    leido = leerInformeVitest(json, arbol);
    apagadas = leerReporte(reporte, { paquete, arbol, exigirAserciones });
  } catch (error) {
    return { ...sinNada, problema: informeIlegible(paquete, error) };
  }
  // Un error que no es de una prueba ni de un archivo (una promesa rechazada sin atrapar, por
  // ejemplo) deja a vitest con código distinto de cero y a todas las pruebas en verde: no se acepta.
  const hayFalla =
    leido.pruebas.some((p) => p.estado === "failed") || leido.archivosFallidos.length > 0;
  if (r.codigo !== 0 && !hayFalla) {
    return {
      ...leido,
      apagadas,
      salidas,
      sinExplicacion: true,
      problema: `${paquete}: vitest salió con ${r.codigo} sin una prueba ni un archivo fallido (¿un error sin atrapar?; ${comoTermino(r)}):\n${r.salida.slice(-1200)}`,
    };
  }
  return { ...leido, apagadas, salidas, problema: null };
}

function informeIlegible(paquete, error) {
  return `${paquete}: no se pudo leer lo que dejó la corrida de sus pruebas: ${error.message}`;
}

/** El reportero de la compuerta: vive junto a este archivo, en la copia de main. */
const REPORTERO = join(dirname(fileURLToPath(import.meta.url)), "reportero.mjs");

/**
 * Lee lo que dejó el reportero de la compuerta y devuelve las reglas que la corrida no cumplió
 * (ninguna se puede declarar): un proyecto donde no valen las banderas, o una prueba que pasó
 * después de reintentar. Si el reportero no dejó nada, la corrida no se puede dar por buena.
 */
export function leerReporte(reporte, { paquete, arbol, exigirAserciones }) {
  if (!existsSync(reporte)) {
    return [
      `${paquete}: el reportero de la compuerta no corrió, así que no se sabe si sus reglas valieron`,
    ];
  }
  const datos = readFileSync(reporte, "utf8")
    .split("\n")
    .filter((linea) => linea.trim() !== "")
    .map((linea) => JSON.parse(linea));
  const proyectos = datos.filter((dato) => dato.tipo === "proyecto");
  if (proyectos.length === 0) {
    return [`${paquete}: el reportero de la compuerta no vio ningún proyecto de vitest`];
  }
  const apagadas = [];
  const raiz = realpathSync(arbol);
  for (const proyecto of proyectos) {
    const cual = proyecto.nombre === "" ? paquete : `${paquete} (proyecto ${proyecto.nombre})`;
    const faltan = [];
    if (exigirAserciones && !proyecto.exigeAserciones) faltan.push("exigir aserciones");
    if (proyecto.reintentos !== 0) faltan.push("sin reintentos");
    if (proyecto.dejaAislar) faltan.push("sin pruebas aisladas");
    if (exigirAserciones && proyecto.aLaVez) {
      faltan.push("pruebas de a una (a la vez, vitest no sabe de qué prueba es cada aserción)");
    }
    if (faltan.length > 0) {
      apagadas.push(
        `${cual}: su configuración deja sin efecto reglas de la compuerta (no se puede declarar): ${faltan.join("; ")}`,
      );
    }
  }
  for (const dato of datos.filter((d) => d.tipo === "reintento")) {
    let archivo = dato.archivo;
    try {
      archivo = relative(raiz, realpathSync(dato.archivo));
    } catch {
      // se deja como vino
    }
    apagadas.push(
      `Prueba que pasó solo después de reintentar ${dato.veces} vez o veces (no se puede declarar): ${archivo} :: ${dato.nombre}`,
    );
  }
  return apagadas;
}

/** Pasa el informe JSON de vitest a una lista de pruebas con su identificador estable. */
export function leerInformeVitest(json, arbol) {
  const informe = JSON.parse(readFileSync(json, "utf8"));
  const raiz = realpathSync(arbol);
  const pruebas = [];
  const archivosFallidos = [];
  for (const archivo of informe.testResults) {
    const ruta = relative(raiz, realpathSync(archivo.name));
    // Un archivo que falla sin ninguna prueba fallida no cargó, o falló un gancho (`beforeAll`): sus
    // pruebas quedan saltadas por eso, y la causa es el archivo.
    const algunaFalla = archivo.assertionResults.some((prueba) => prueba.status === "failed");
    if (archivo.status === "failed" && !algunaFalla) {
      archivosFallidos.push({ archivo: ruta, mensaje: (archivo.message ?? "").slice(0, 400) });
    }
    for (const prueba of archivo.assertionResults) {
      const nombre = [...(prueba.ancestorTitles ?? []), prueba.title].join(" > ");
      pruebas.push({
        archivo: ruta,
        nombre,
        id: `${ruta} :: ${nombre}`,
        estado: prueba.status,
        mensaje: (prueba.failureMessages ?? []).join(" ").slice(0, 400),
        linea: prueba.location?.line ?? null,
      });
    }
  }
  return { pruebas, archivosFallidos };
}

/**
 * Lista las pruebas de un paquete sin correrlas. `vitest list` no sirve: deja sin expandir los
 * títulos de `it.each` (`%j`, `${nombre}`) y sus nombres no calzan con los del informe. En cambio,
 * correr con un filtro de nombre que nada cumple recoge todas las pruebas con su nombre final, las
 * da por saltadas y no ejecuta ninguna (ni los `beforeAll` de sus archivos).
 */
export async function listarVitest({
  arbol,
  paquete,
  carpetaSalida,
  env,
  limiteMs = Math.min(LIMITE_DE_LISTA_MS, LIMITE_POR_PAQUETE_MS),
}) {
  mkdirSync(carpetaSalida, { recursive: true });
  const json = join(carpetaSalida, `lista-${paquete.replaceAll("/", "_")}.json`);
  const previo = await pasosPrevios(arbol, paquete, env);
  if (previo !== null) return { ids: new Set(), problema: previo, archivosFallidos: [] };
  const comando = "vitest run -t <nada> (lista las pruebas sin correrlas)";
  const r = await correr(
    vitestBin(arbol),
    ["run", "-t", "__ninguna_prueba_se_llama_asi__", "--reporter=json", `--outputFile=${json}`],
    {
      cwd: join(arbol, paquete),
      env,
      limiteMs,
      aviso: nuevoAviso(),
      alVencer: alVencerVitest({ arbol, paquete, fase: "lista", env, limiteMs, comando }),
      alDescartar: descartarRastro,
    },
  );
  if (r.vencido) {
    return {
      ids: new Set(),
      archivosFallidos: [],
      problema: null,
      noTermino: noTermino({ paquete, fase: "lista", r }),
    };
  }
  if (!existsSync(json)) {
    const que = "no se pudo listar las pruebas";
    return {
      ids: new Set(),
      archivosFallidos: [],
      problema: await sinInforme({ que, arbol, paquete, fase: "lista", comando, env, r }),
    };
  }
  let leido;
  try {
    leido = leerInformeVitest(json, arbol);
  } catch (error) {
    return { ids: new Set(), problema: informeIlegible(paquete, error), archivosFallidos: [] };
  }
  const { pruebas, archivosFallidos } = leido;
  // Un código distinto de cero sin un archivo ni una prueba que lo explique es una lista que puede
  // estar cortada: las pruebas que le falten se podrían borrar sin que nadie las echara de menos.
  const explicado = archivosFallidos.length > 0 || pruebas.some((p) => p.estado === "failed");
  const problema =
    r.codigo === 0 || explicado
      ? null
      : `${paquete}: la lista de sus pruebas no se puede dar por entera: vitest salió con ${r.codigo} sin decir qué archivo falló:\n${r.salida.slice(-1000)}`;
  return { ids: new Set(pruebas.map((p) => p.id)), problema, archivosFallidos };
}

/** Los paquetes con `package.json` de un árbol y de quién dependen dentro del repo. */
export function grafoDePaquetes(arbol) {
  const paquetes = new Map();
  for (const raiz of RAICES_DE_PAQUETES) {
    const carpeta = join(arbol, raiz);
    if (!existsSync(carpeta)) continue;
    for (const nombre of readdirNombres(carpeta)) {
      const manifiesto = join(carpeta, nombre, "package.json");
      if (!existsSync(manifiesto)) continue;
      const json = JSON.parse(readFileSync(manifiesto, "utf8"));
      const declaradas = [
        "dependencies",
        "devDependencies",
        "peerDependencies",
        "optionalDependencies",
      ].flatMap((campo) => Object.keys(json[campo] ?? {}));
      paquetes.set(`${raiz}/${nombre}`, { nombre: json.name, declaradas: new Set(declaradas) });
    }
  }
  return paquetes;
}

/** Los paquetes que dependen, directa o indirectamente, de `paquete` (mirando varios grafos). */
export function dependientesDe(paquete, grafos) {
  const resultado = new Set();
  const pendientes = [paquete];
  while (pendientes.length > 0) {
    const actual = pendientes.pop();
    for (const grafo of grafos) {
      const nombre = grafo.get(actual)?.nombre;
      if (nombre === undefined) continue;
      for (const [otro, { declaradas }] of grafo) {
        if (declaradas.has(nombre) && !resultado.has(otro) && otro !== paquete) {
          resultado.add(otro);
          pendientes.push(otro);
        }
      }
    }
  }
  return resultado;
}
