#!/usr/bin/env node
// La compuerta de pruebas (ADR 0119). Corre desde una copia de origin/main, nunca desde el
// árbol del PR: lo lanza `~/.mixto/compuerta.sh`, que la saca con `git archive`. Lo que un PR cambie
// de este guion vale para el PR siguiente, no para él.
//
//   node index.mjs --arbol <carpeta del PR ya juntado con main> --main <revisión de main>
//                  [--pr <número> | --cuerpo <archivo>] [--declaracion <archivo>]
//                  [--guardar-en <carpeta>]
//                  [--parte k/n --dejar-en <carpeta> | --juntar <carpeta>]   (see reparto.mjs)
//
// Con un rojo, la salida de los paquetes de vitest y los archivos de node:test que cayeron en P, A, C
// o con carga se copia a `--guardar-en` o, sin él, junto a `--cuerpo` (ADR 0206). Con todo verde no
// se guarda nada.
//
// Sale con 0 si todo está en verde (con o sin cambios declarados) y con 1 si algo no se puede aceptar.
// Con 3, si no pudo leer la descripción del PR: no juzgó nada (ADR 0139). Con 2, si no pudo correr.
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  copiarArbol,
  guardarGit,
  iniciarGit,
  instalar,
  listar,
  reponerDeMain,
  superponerLadoDePruebas,
} from "./arboles.mjs";
import { arrancarCarga } from "./carga.mjs";
import { cruzar, leerDeclaraciones, usarLasDeCarga } from "./declaracion.mjs";
import { DescripcionIlegible, leerDescripcion } from "./descripcion.mjs";
import {
  ajuste,
  correr,
  correrVitest,
  cortarTodo,
  dependientesDe,
  enParalelo,
  grafoDePaquetes,
  listarVitest,
  PARALELO,
  paquetesConVitest,
} from "./ejecutar.mjs";
import { reglasDeTexto } from "./estatica.mjs";
import {
  archivos as archivosDe,
  cambios as cambiosDe,
  esAncestro,
  extraer,
  resolver,
  sucio,
} from "./git.mjs";
import { cayo, cayoNode, guardarCaidas } from "./guardar.mjs";
import { lineasTocadas, pasanConMain } from "./igual-con-main.mjs";
import {
  carpetaDePaquete,
  esArchivoDePrueba,
  esConfigDeVitest,
  esDelLadoDePruebas,
  esPruebaDeNode,
  esRecorrido,
  paqueteDe,
  paquetesSinMain,
} from "./lado-de-pruebas.mjs";
import { correrNode } from "./nodetest.mjs";
import { pruebasSinJuzgar } from "./paquetes-nuevos.mjs";
import { listarRecorridos } from "./recorridos.mjs";
import {
  createSplit,
  FILES_TO_SLICE,
  joinSlices,
  weightOfList,
  weightOfPackage,
} from "./reparto.mjs";
import { vigilarResiduos } from "./residuos.mjs";
import { comprobarServicios, VARIABLE_LISTA } from "./servicios.mjs";

const SIN_ASERCION = "expected any number of assertion";
/** Cómo se nombra cada paso en el motivo de un paquete que no terminó. */
const NOMBRE_DE_FASE = {
  P: "las pruebas del PR",
  A: "las pruebas de main contra el código del PR",
  lista: "al listar las pruebas de main",
  C: "las pruebas nuevas o cambiadas contra el código de main",
  carga: "las pruebas nuevas o cambiadas con la máquina cargada",
};

function textoDeTope(ms) {
  return ms < 60_000 ? `${Math.round(ms / 1000)} s` : `${Math.round((ms / 60_000) * 10) / 10} min`;
}

/**
 * Un solo motivo por paquete que no terminó, con lo que quedó sin correr y la ruta de su rastro. No
 * es una falla de sus pruebas ni un cambio por declarar: el resultado es rojo y la causa se busca en
 * el rastro (ADR 0129).
 */
function motivoDeNoTermino(paquete, entradas) {
  const partes = entradas.map((e) => {
    let sinCorrer = `${e.sinCorrer} pruebas de main quedaron sin correr`;
    if (e.sinCorrer === null)
      sinCorrer = "no se pudo contar las pruebas de main que quedaron sin correr";
    if (e.fase === "C") sinCorrer = "no se supo cuáles de sus pruebas pasan con el código de main";
    if (e.fase === "carga") sinCorrer = "no se supo si sus pruebas pasan con la máquina cargada";
    const rastro = e.rastro
      ? `rastro: ${e.rastro}`
      : `sin rastro (${e.motivoSinRastro ?? "no se recogió"})`;
    // El aviso solo existe en las pruebas de la compuerta (ADR 0170): no se dice que pasó un tope.
    const corte = e.porAviso
      ? "se cortó porque avisó que estaba colgado"
      : `pasó el tope de ${textoDeTope(e.limiteMs)}`;
    return `${NOMBRE_DE_FASE[e.fase] ?? e.fase} ${corte} (${sinCorrer}; ${rastro})`;
  });
  return `${paquete} no terminó: ${partes.join("; ")}`;
}
/** Cuántas líneas de un mismo tipo se imprimen antes de resumir. */
const TOPE_LINEAS = 25;

function leerArgumentos(argv) {
  const opciones = {};
  for (let i = 0; i < argv.length; i += 2) {
    const nombre = argv[i];
    if (!nombre.startsWith("--") || argv[i + 1] === undefined) {
      throw new Error(`Argumento que no entiendo: ${nombre}`);
    }
    opciones[nombre.slice(2)] = argv[i + 1];
  }
  return opciones;
}

/**
 * Si algún paquete de main declara `pg`: entonces hay pruebas que pueden dejar bases, y hay que
 * mirarlas. Lo dice main, para que un PR no apague la mirada quitando la dependencia. Un
 * `package.json` que no se puede leer cuenta como que sí: no se sabe, así que se mira.
 */
function declaraPg(base, archivosMain) {
  return archivosMain
    .filter((ruta) => /(^|\/)package\.json$/.test(ruta))
    .some((ruta) => {
      try {
        const paquete = JSON.parse(readFileSync(join(base, ruta), "utf8"));
        return ["dependencies", "devDependencies"].some((c) => paquete[c]?.pg !== undefined);
      } catch {
        return true;
      }
    });
}

/** La salida de «no pude leer la descripción»: ni verde ni un rojo de lo que el PR declara. */
const SIN_DESCRIPCION = 3;

function cerrarSinDescripcion(motivo) {
  console.log("\n== Resumen de la compuerta de pruebas ==");
  console.log(`  No se pudo leer la descripción del PR: ${motivo}`);
  console.log(
    "  Sin ella no se sabe qué declara el PR, así que no se corrió ni se juzgó nada: no es un rojo " +
      "de sus declaraciones ni de sus pruebas. Hay que volver a correr la compuerta.",
  );
  console.log("RESULTADO DE LA COMPUERTA: NO SE PUDO LEER LA DESCRIPCIÓN DEL PR");
  return SIN_DESCRIPCION;
}

function cortar(lineas) {
  if (lineas.length <= TOPE_LINEAS) return lineas;
  return [...lineas.slice(0, TOPE_LINEAS), `… y ${lineas.length - TOPE_LINEAS} más`];
}

/** Agrupa fallas por archivo: más de tres en uno se declaran por el archivo entero. */
function hallazgosPorArchivo(items, tipoPrueba, tipoArchivo, texto) {
  const porArchivo = new Map();
  for (const item of items) {
    const lista = porArchivo.get(item.archivo) ?? [];
    lista.push(item);
    porArchivo.set(item.archivo, lista);
  }
  const hallazgos = [];
  for (const [archivo, lista] of porArchivo) {
    if (lista.length > 3) {
      hallazgos.push({
        tipo: tipoArchivo,
        clave: archivo,
        archivo,
        mensaje:
          `${texto} en ${archivo}: ${lista.length} pruebas (la primera: ${lista[0].nombre})` +
          (lista[0].donde ? `\n      ${lista.map((i) => i.donde).join("\n      ")}` : ""),
      });
    } else {
      for (const item of lista) {
        hallazgos.push({
          tipo: tipoPrueba,
          clave: item.id,
          archivo,
          mensaje: `${texto}: ${item.id}${item.mensaje ? `\n      ${item.mensaje.split("\n")[0]}` : ""}`,
        });
      }
    }
  }
  return hallazgos;
}

/** Lo que hay que borrar pase lo que pase, también si a la compuerta la corta una señal. */
const limpiezas = [];
process.on("exit", () => {
  cortarTodo();
  for (const limpiar of limpiezas) {
    try {
      limpiar();
    } catch {
      // se sigue con lo demás
    }
  }
});
for (const senal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
  process.on(senal, () => {
    console.error(`\nLa compuerta se cortó (${senal}): mata lo que lanzó y borra sus árboles.`);
    process.exit(130);
  });
}

async function ejecutar() {
  const inicio = Date.now();
  const opciones = leerArgumentos(process.argv.slice(2));
  if (!opciones.arbol || !opciones.main) {
    throw new Error(
      "Uso: index.mjs --arbol <carpeta> --main <revisión> [--pr N | --cuerpo f] [--declaracion f] " +
        "[--guardar-en carpeta]",
    );
  }
  const arbol = realpathSync(opciones.arbol);
  const env = { ...process.env };
  const rojos = [];
  const avisos = [];
  const hallazgos = [];
  const informe = [];
  // Lo que corrió con la máquina cargada: de ahí sale qué declaraciones de carga valen.
  const corrieronConCarga = { pruebas: new Set(), archivos: new Set() };
  // Los paquetes que pasaron su tope: paquete -> una entrada por paso. Un solo motivo por paquete.
  const noTerminaron = new Map();
  // Los paquetes que cayeron en una fase, con las rutas de sus salidas: si el resultado es rojo, se
  // guardan antes de borrar la carpeta temporal (ADR 0206).
  const caidas = [];
  const anotarCaida = (fase, paquete, corrida, { fallasCuentan = true } = {}) => {
    if (cayo(corrida, { fallasCuentan })) caidas.push({ fase, paquete, salidas: corrida.salidas });
  };
  // Lo mismo con node:test, archivo por archivo: cada uno corre en su proceso y deja su salida.
  const anotarCaidasNode = (fase, archivos, { fallasCuentan = true } = {}) => {
    for (const a of archivos) {
      if (cayoNode(a, { fallasCuentan }))
        caidas.push({ fase, paquete: a.archivo, salidas: [a.salida] });
    }
  };
  /** Los paquetes cuyo vitest no dejó informe en P: de ellos tampoco se sabe qué cambia. */
  const paquetesSinInforme = new Set();
  const anotarNoTermino = (noTermino, sinCorrer) => {
    const entradas = noTerminaron.get(noTermino.paquete) ?? [];
    entradas.push({ ...noTermino, sinCorrer });
    noTerminaron.set(noTermino.paquete, entradas);
    avisos.push(...noTermino.avisos);
  };
  const motivosDeNoTermino = () =>
    [...noTerminaron].map(([paquete, entradas]) => motivoDeNoTermino(paquete, entradas));
  const fase = (texto) =>
    console.log(`\n== ${texto} (${Math.round((Date.now() - inicio) / 1000)} s)`);
  const terminar = (extra = []) => {
    rojos.push(...extra, ...motivosDeNoTermino());
    return cerrar(rojos, [], avisos, informe, inicio);
  };

  fase("Antes de empezar");
  let main;
  let punta;
  try {
    main = resolver(arbol, opciones.main);
    punta = resolver(arbol, "HEAD");
  } catch (error) {
    return terminar([`No se pudo leer la revisión de main o la punta: ${error.message}`]);
  }
  if (!esAncestro(arbol, main, punta)) {
    return terminar([
      `main (${main.slice(0, 7)}) no está dentro de esta rama: trae main a la rama y vuelve a correr.`,
    ]);
  }
  if (sucio(arbol)) {
    return terminar(["El árbol tiene cambios sin guardar: guarda (commit) lo que quieres probar."]);
  }
  const errores = await comprobarServicios(env);
  if (errores.length > 0) return terminar(errores);

  const corteDeGh = new AbortController();
  limpiezas.push(() => corteDeGh.abort());
  let descripcion;
  try {
    descripcion = await leerDescripcion(opciones, { env, signal: corteDeGh.signal });
  } catch (error) {
    if (!(error instanceof DescripcionIlegible)) throw error;
    return cerrarSinDescripcion(error.message);
  }
  const { declaraciones, errores: erroresDeclaracion } = leerDeclaraciones(descripcion);
  rojos.push(...erroresDeclaracion);
  const cambios = cambiosDe(arbol, main, punta);
  console.log(
    `main ${main.slice(0, 7)}, punta ${punta.slice(0, 7)}: ${cambios.length} archivos cambiados`,
  );

  // One machine or several (ADR 0301): it only changes where the long runs happen, never a rule.
  const split = createSplit(opciones, { main, punta });

  fase("Reglas de texto");
  const texto = reglasDeTexto({ cwd: arbol, main, punta, cambios });
  rojos.push(...texto.rojos);
  hallazgos.push(...texto.hallazgos);
  avisos.push(...texto.avisos);

  const tmp = mkdtempSync(join(tmpdir(), "compuerta-"));
  // Si la cortan (el control se interrumpe), no deja nada atrás: `finally` no corre con una señal.
  limpiezas.push(() => rmSync(tmp, { recursive: true, force: true }));
  try {
    fase("Árboles de trabajo");
    const base = join(tmp, "base");
    const cabeza = join(tmp, "cabeza");
    for (const carpeta of [base, cabeza]) mkdirSync(carpeta);
    extraer(arbol, main, base);
    extraer(arbol, punta, cabeza);
    const arbolA = join(tmp, "a");
    const arbolC = join(tmp, "c");
    const arbolL = join(tmp, "l");
    copiarArbol(cabeza, arbolA);
    superponerLadoDePruebas(arbolA, base);
    // El árbol C empieza como main puro: de ahí sale la lista de las pruebas de main. Las pruebas
    // del PR que main puede correr se le ponen encima después de listar.
    copiarArbol(base, arbolC);
    copiarArbol(cabeza, arbolL);
    // Toda configuración de biome sale de main, no solo la de la raíz: una anidada del PR
    // (`packages/x/biome.json`) apaga el lint de su carpeta igual que cambiar la de arriba.
    reponerDeMain(arbolL, base, (ruta) => /(^|\/)biome\.jsonc?$/.test(ruta));

    const archivosMain = archivosDe(arbol, main);
    // Los paquetes del PR que main no tiene: sus pruebas no van al árbol C y la fase C lo
    // dice en vez de correrlas. Una sola cuenta para las dos cosas.
    const archivosPunta = archivosDe(arbol, punta);
    const paquetesNuevos = paquetesSinMain(archivosMain, archivosPunta);
    const paquetesMain = paquetesConVitest(base);
    const paquetesPunta = paquetesConVitest(cabeza);
    if (paquetesPunta.length === 0) {
      rojos.push("No se encontró ningún paquete con pruebas de vitest: no se probó nada.");
    }

    const testFiles = (carpeta) => {
      const files = listar(carpeta).filter((f) => esArchivoDePrueba(f) && !esRecorrido(f));
      return (paquete) => files.filter((f) => f.startsWith(`${paquete}/`)).length;
    };
    const filesInMain = testFiles(base);
    const filesInHead = testFiles(cabeza);
    /** Runs vitest on each package, whole or in slices, and returns one run per package. */
    const runPackages = async (nombre, trabajos, filesOf, opcionesDeVitest) => {
      const units = trabajos.map(({ paquete, archivos }) => {
        const files = filesOf(paquete);
        // Never more slices than files: vitest takes an empty slice as an error.
        const slices =
          archivos.length === 0 && files >= FILES_TO_SLICE ? Math.min(split.slices, files) : 1;
        const peso =
          archivos.length === 0
            ? weightOfPackage(paquete, files) / slices
            : 5 + archivos.length * 3;
        return Array.from({ length: slices }, (_, i) => {
          const tramo = slices === 1 ? null : `${i + 1}/${slices}`;
          return {
            clave: tramo === null ? paquete : `${paquete} ${tramo}`,
            peso,
            correr: () =>
              correrVitest({ ...opcionesDeVitest, paquete, archivos, tramo, fase: nombre, env }),
          };
        });
      });
      const runs = await split.run(nombre, units.flat(), {
        maximo: PARALELO,
        empty: () => ({
          pruebas: [],
          archivosFallidos: [],
          apagadas: [],
          salidas: [],
          problema: null,
        }),
      });
      return units.map((slices) => joinSlices(runs.splice(0, slices.length)));
    };
    /** Runs node:test files, one unit each, and returns everything together. */
    const runNodeFiles = async (nombre, { arbol: donde, archivos, carpetaSalida }) => {
      const runs = await split.run(
        nombre,
        archivos.map((archivo) => ({
          clave: archivo,
          peso: 1 + statSync(join(donde, archivo)).size / 1500,
          correr: () => correrNode({ arbol: donde, archivos: [archivo], env, carpetaSalida }),
        })),
        {
          maximo: PARALELO,
          empty: () => ({ pruebas: [], problemas: [], incompletas: [], archivos: [] }),
        },
      );
      return {
        pruebas: runs.flatMap((r) => r.pruebas),
        problemas: runs.flatMap((r) => r.problemas),
        archivos: runs.flatMap((r) => r.archivos),
      };
    };

    fase("Lint con la configuración de main");
    if (!split.isPart) {
      const biome = ajuste("COMPUERTA_BIOME", join(arbol, "node_modules", ".bin", "biome"));
      if (existsSync(biome)) {
        const r = await correr(biome, ["check", "."], {
          cwd: arbolL,
          env,
          limiteMs: 5 * 60 * 1000,
        });
        if (r.codigo !== 0) {
          rojos.push(
            `biome check con la configuración de biome de main da error (no se puede declarar):\n${r.salida.slice(-1500)}`,
          );
        }
      } else {
        rojos.push(
          `No hay biome en ${biome}: no se corrió el lint con la configuración de main ` +
            "(no se puede declarar). Instala las dependencias del árbol y vuelve a correr.",
        );
      }
    }

    fase("Dependencias de los árboles");
    const [falloA, falloC] = await Promise.all(
      [arbolA, arbolC].map(
        async (carpeta) => (await iniciarGit(carpeta, env)) ?? (await instalar(carpeta, env)),
      ),
    );
    if (falloA !== null) return terminar([falloA]);
    if (falloC !== null) return terminar([falloC]);

    // La lista de las pruebas de main sale de main puro: su código, su configuración y sus
    // ayudantes. Si saliera de un árbol con algo del PR, lo que el PR cambie fuera del lado de las
    // pruebas (los datos que recorre un `it.each`, una configuración que excluye) borraría la
    // prueba de las dos listas a la vez y nadie la echaría de menos. Para listar no se exige ningún
    // servicio: esa lista vale para correr, y main puede no conocer un nombre que este PR estrena.
    fase("La lista de las pruebas de main, desde main puro");
    const envDeLista = { ...env };
    delete envDeLista[VARIABLE_LISTA];
    const paquetesListados = paquetesMain.filter((p) => paquetesPunta.includes(p));
    const listasMain = await split.run(
      "lista",
      paquetesListados.map((paquete) => ({
        clave: paquete,
        peso: weightOfList(filesInMain(paquete)),
        correr: () =>
          listarVitest({
            arbol: arbolC,
            paquete,
            carpetaSalida: join(tmp, "listas"),
            env: envDeLista,
          }),
      })),
      {
        maximo: PARALELO,
        empty: () => ({ ids: new Set(), problema: null, archivosFallidos: [] }),
      },
    );
    const idsMain = new Set();
    // Las pruebas de main de cada paquete, de su propia lista (no del prefijo de una ruta).
    const idsDelPaquete = new Map();
    listasMain.forEach((lista, i) => {
      if (lista.noTermino) anotarNoTermino(lista.noTermino, null);
      // De una lista que falló sin una sola prueba no se sabe cuántas tiene el paquete: no son cero.
      else if (!lista.problema || lista.ids.size > 0)
        idsDelPaquete.set(paquetesListados[i], lista.ids);
    });
    for (const lista of listasMain) {
      if (lista.problema) rojos.push(lista.problema);
      for (const f of lista.archivosFallidos) {
        rojos.push(
          `La prueba de main ${f.archivo} no carga en main mismo, así que no se sabe qué pruebas tiene: ${f.mensaje.split("\n")[0]}`,
        );
      }
      for (const id of lista.ids) idsMain.add(id);
    }
    // Una lista vacía de un paquete con pruebas no es «nada puede desaparecer»: es no haber mirado.
    listasMain.forEach((lista, i) => {
      if (lista.noTermino || lista.problema || lista.archivosFallidos.length > 0) return;
      if (lista.ids.size === 0) {
        rojos.push(
          `La lista de las pruebas de main de ${paquetesListados[i]} salió vacía: no se sabe si alguna desaparece`,
        );
      }
    });
    const recorridosDeMain = split.isPart
      ? { ids: null, problema: null }
      : await listarRecorridos(arbolC, envDeLista);
    if (recorridosDeMain.problema) {
      rojos.push(
        `Los recorridos de main no se pueden listar en main mismo: ${recorridosDeMain.problema}`,
      );
    }
    superponerLadoDePruebas(arbolC, cabeza, paquetesNuevos);
    const falloGuardar = await guardarGit(arbolC, env);
    if (falloGuardar !== null) return terminar([falloGuardar]);

    // P: todas las pruebas del PR, con las reglas de la compuerta.
    fase("P: las pruebas del PR con las reglas de la compuerta");
    const salidaP = join(tmp, "salida-p");
    const corridasP = await runPackages(
      "P",
      paquetesPunta.map((paquete) => ({ paquete, archivos: [] })),
      filesInHead,
      { arbol, carpetaSalida: salidaP },
    );
    const pruebasP = [];
    // Las pruebas de main de un paquete que no terminó en P no corrieron: no están desaparecidas.
    const idsSinCorrer = new Set();
    // Tampoco las de uno cuyo vitest murió o no arrancó sin dejar informe (ADR 0170).
    const idsSinInforme = new Set();
    corridasP.forEach((corrida, i) => {
      const paquete = paquetesPunta[i];
      anotarCaida("P", paquete, corrida);
      if (corrida.noTermino) {
        const ids = idsDelPaquete.get(paquete);
        anotarNoTermino(corrida.noTermino, ids === undefined ? null : ids.size);
        for (const id of ids ?? []) idsSinCorrer.add(id);
      }
      if (corrida.sinInforme) {
        const ids = idsDelPaquete.get(paquete);
        for (const id of ids ?? []) idsSinInforme.add(id);
        paquetesSinInforme.add(paquete);
        const cuantas =
          ids === undefined
            ? "no se pudo contar las pruebas de main que quedaron sin correr"
            : `${ids.size} pruebas de main quedaron sin correr`;
        const [causa, ...resto] = corrida.problema.split("\n");
        rojos.push([`${causa} ${cuantas}`, ...resto].join("\n"));
      } else if (corrida.problema) rojos.push(corrida.problema);
      rojos.push(...corrida.apagadas);
      pruebasP.push(...corrida.pruebas);
      for (const f of corrida.archivosFallidos) rojos.push(`${f.archivo} no cargó: ${f.mensaje}`);
      if (!corrida.problema && !corrida.noTermino && corrida.pruebas.length === 0)
        rojos.push(`${paquete} no tiene ninguna prueba`);
    });
    const sinAsercion = pruebasP.filter(
      (p) => p.estado === "failed" && p.mensaje.includes(SIN_ASERCION),
    );
    const fallan = pruebasP.filter(
      (p) => p.estado === "failed" && !p.mensaje.includes(SIN_ASERCION),
    );
    const saltadas = pruebasP.filter((p) => !["passed", "failed"].includes(p.estado));
    rojos.push(
      ...cortar(
        sinAsercion.map((p) => `Prueba sin ninguna aserción (no se puede declarar): ${p.id}`),
      ),
    );
    rojos.push(...cortar(fallan.map((p) => `Falla: ${p.id}\n      ${p.mensaje.split("\n")[0]}`)));
    rojos.push(
      ...cortar(
        saltadas.map(
          (p) => `Prueba saltada o pendiente (${p.estado}; no se puede declarar): ${p.id}`,
        ),
      ),
    );
    informe.push(
      `P: ${pruebasP.length} pruebas; ${fallan.length} fallan, ${sinAsercion.length} sin aserción, ${saltadas.length} saltadas o pendientes`,
    );
    const idsPunta = new Set(pruebasP.map((p) => p.id));

    // A: las pruebas de main contra el código del PR, solo lo que el PR toca.
    fase("A: las pruebas de main contra el código del PR");
    const grafos = [grafoDePaquetes(base), grafoDePaquetes(cabeza)];
    const renombres = new Map(
      cambios.filter((c) => c.estado === "R").map((c) => [c.anterior, c.ruta]),
    );
    const completos = new Set();
    const porPaquete = new Map();
    const nodeCambiadas = new Set();
    for (const c of cambios) {
      const rutaMain = c.estado === "A" ? null : (c.anterior ?? c.ruta);
      const lado =
        esDelLadoDePruebas(c.ruta) || (rutaMain !== null && esDelLadoDePruebas(rutaMain));
      if (!lado) continue;
      if (rutaMain !== null && esPruebaDeNode(rutaMain)) {
        nodeCambiadas.add(rutaMain);
        continue;
      }
      // Los recorridos y su apoyo no son de vitest: se comparan por su lista, abajo.
      if (rutaMain !== null && /(^|\/)(e2e\/|playwright\.config\.)/.test(rutaMain)) continue;
      const paquete = paqueteDe(rutaMain ?? c.ruta, paquetesMain);
      if (paquete === null) continue;
      if (rutaMain === null) {
        // Lo que el PR agrega, main no lo tiene: ninguna prueba de main lo usa. La excepción es la
        // configuración de vitest de un paquete que no tenía: cambia cómo corren todas sus pruebas.
        if (esConfigDeVitest(c.ruta)) completos.add(paquete);
        continue;
      }
      if (esArchivoDePrueba(rutaMain)) {
        const lista = porPaquete.get(paquete) ?? new Set();
        lista.add(rutaMain.slice(paquete.length + 1));
        porPaquete.set(paquete, lista);
      } else if (esConfigDeVitest(rutaMain)) {
        // Una configuración solo afecta a su paquete.
        completos.add(paquete);
      } else {
        // Un ayudante de prueba lo usan otros paquetes: corren también los que dependen del suyo.
        completos.add(paquete);
        for (const otro of dependientesDe(paquete, grafos)) completos.add(otro);
      }
    }
    const quitados = paquetesMain.filter((p) => !paquetesPunta.includes(p));
    for (const quitado of quitados) {
      for (const ruta of archivosMain.filter(
        (r) => r.startsWith(`${quitado}/`) && esArchivoDePrueba(r),
      )) {
        hallazgos.push({
          tipo: "quita",
          clave: ruta,
          archivo: ruta,
          mensaje: `El PR borra el paquete ${quitado} y con él ${ruta}`,
        });
      }
    }
    const trabajosA = [];
    for (const paquete of paquetesMain.filter((p) => paquetesPunta.includes(p))) {
      if (completos.has(paquete)) trabajosA.push({ paquete, archivos: [] });
      else if (porPaquete.has(paquete))
        trabajosA.push({ paquete, archivos: [...porPaquete.get(paquete)] });
    }
    const salidaA = join(tmp, "salida-a");
    const corridasA = await runPackages("A", trabajosA, filesInMain, {
      arbol: arbolA,
      // Que una prueba tenga aserciones lo exige P sobre las pruebas del PR; aquí se mira la
      // conducta de las de main, y una de main sin aserción (de antes de la compuerta) no es de este PR.
      exigirAserciones: false,
      carpetaSalida: salidaA,
    });
    const fallanA = [];
    const saltadasA = [];
    corridasA.forEach((corrida, i) => {
      anotarCaida("A", trabajosA[i].paquete, corrida);
      if (corrida.noTermino) {
        // Lo que no corrió son las pruebas de main que este paso tenía que correr.
        const { paquete, archivos } = trabajosA[i];
        const ids = idsDelPaquete.get(paquete);
        const sinCorrer =
          ids === undefined
            ? null
            : [...ids].filter(
                (id) =>
                  archivos.length === 0 ||
                  archivos.some((a) => id.startsWith(`${paquete}/${a} :: `)),
              ).length;
        anotarNoTermino(corrida.noTermino, sinCorrer);
      }
      if (corrida.problema) rojos.push(corrida.problema);
      rojos.push(...corrida.apagadas);
      const archivosRotos = new Set(corrida.archivosFallidos.map((f) => f.archivo));
      for (const f of corrida.archivosFallidos) {
        hallazgos.push({
          tipo: "cambia-conducta-archivo",
          clave: f.archivo,
          archivo: f.archivo,
          mensaje: `La prueba de main ${f.archivo} ya no carga, o falla uno de sus ganchos, con el código del PR: ${f.mensaje.split("\n")[0]}`,
        });
      }
      for (const p of corrida.pruebas) {
        if (p.estado === "failed") fallanA.push(p);
        // Lo que se saltó porque su archivo falló ya está dicho arriba (y se declara por archivo).
        else if (p.estado !== "passed" && !archivosRotos.has(p.archivo)) saltadasA.push(p);
      }
    });
    hallazgos.push(
      ...hallazgosPorArchivo(
        fallanA,
        "cambia-conducta",
        "cambia-conducta-archivo",
        "Una prueba de main falla con el código del PR",
      ),
    );
    // Una prueba de main que con el código del PR se salta dejó de comprobar algo: se declara como
    // cambio de conducta (las del PR, en P, no se pueden saltar nunca).
    hallazgos.push(
      ...hallazgosPorArchivo(
        saltadasA,
        "cambia-conducta",
        "cambia-conducta-archivo",
        "Una prueba de main se salta con el código del PR",
      ),
    );
    informe.push(
      `A: ${trabajosA.length} paquetes (${trabajosA.filter((t) => t.archivos.length === 0).length} completos); ` +
        `${corridasA.reduce((n, c) => n + c.pruebas.length, 0)} pruebas de main; ${fallanA.length} fallan con el código del PR`,
    );

    // Ninguna prueba de main desaparece.
    fase("Ninguna prueba de main desaparece");
    const faltan = [];
    for (const id of idsMain) {
      if (idsSinCorrer.has(id) || idsSinInforme.has(id)) continue;
      const separador = id.indexOf(" :: ");
      const archivo = id.slice(0, separador);
      const nombre = id.slice(separador + 4);
      const nuevoId = `${renombres.get(archivo) ?? archivo} :: ${nombre}`;
      if (!idsPunta.has(nuevoId)) faltan.push({ id, archivo, nombre, mensaje: "" });
    }
    hallazgos.push(
      ...hallazgosPorArchivo(faltan, "quita", "quita-archivo", "Una prueba de main desaparece"),
    );
    informe.push(
      `Pruebas de main: ${idsMain.size}; desaparecen ${faltan.length}` +
        (idsSinCorrer.size > 0
          ? `; ${idsSinCorrer.size} sin correr porque su paquete no terminó`
          : "") +
        (idsSinInforme.size > 0
          ? `; ${idsSinInforme.size} sin correr porque su vitest no dejó informe`
          : ""),
    );

    // node:test
    fase("node:test");
    const nodePunta = listar(cabeza).filter(esPruebaDeNode).sort();
    const {
      pruebas: pruebasNodeP,
      problemas: problemasNodeP,
      archivos: archivosNodeP,
    } = await runNodeFiles("node-P", {
      arbol,
      archivos: nodePunta,
      carpetaSalida: join(tmp, "salida-node-p"),
    });
    anotarCaidasNode("P", archivosNodeP);
    rojos.push(...problemasNodeP);
    for (const p of pruebasNodeP) {
      if (p.estado === "failed") rojos.push(`Falla (node:test): ${p.id}`);
      else if (p.estado !== "passed")
        rojos.push(`Prueba de node:test saltada o pendiente (no se puede declarar): ${p.id}`);
    }
    const idsNodePunta = new Set(pruebasNodeP.map((p) => p.id));
    // Las pruebas de node:test que main tiene en los archivos que el PR cambia.
    const idsNodeMain = new Set();
    if (nodeCambiadas.size > 0) {
      const {
        pruebas: pruebasNodeA,
        problemas,
        archivos: archivosNodeA,
      } = await runNodeFiles("node-A", {
        arbol: arbolA,
        archivos: [...nodeCambiadas].filter((r) => existsSync(join(arbolA, r))),
        carpetaSalida: join(tmp, "salida-node-a"),
      });
      anotarCaidasNode("A", archivosNodeA);
      rojos.push(...problemas);
      for (const p of pruebasNodeA) idsNodeMain.add(p.id);
      hallazgos.push(
        ...hallazgosPorArchivo(
          pruebasNodeA.filter((p) => p.estado === "failed"),
          "cambia-conducta",
          "cambia-conducta-archivo",
          "Una prueba de main (node:test) falla con el código del PR",
        ),
      );
      const faltanNode = pruebasNodeA.filter((p) => {
        const nuevo = `${renombres.get(p.archivo) ?? p.archivo} :: ${p.nombre}`;
        return !idsNodePunta.has(nuevo);
      });
      hallazgos.push(
        ...hallazgosPorArchivo(
          faltanNode,
          "quita",
          "quita-archivo",
          "Una prueba de main (node:test) desaparece",
        ),
      );
    }
    informe.push(`node:test: ${pruebasNodeP.length} pruebas del PR`);

    // A part has already left what it ran; whoever joins the parts judges it.
    if (split.isPart) {
      fase("Parte terminada: sus resultados se juzgan al juntarlas");
      return 0;
    }

    // Recorridos
    fase("Recorridos (lista, sin correrlos)");
    const recorridosMain = await listarRecorridos(arbolA, env);
    const recorridosPunta = await listarRecorridos(arbol, env);
    if (recorridosPunta.problema) rojos.push(recorridosPunta.problema);
    // Los recorridos de main que ya no se pueden ni listar con el código del PR son un cambio de
    // conducta de todos ellos (se declara con la carpeta). La comparación de abajo no depende de
    // eso: usa la lista de main puro, así que declarar la carpeta no esconde un recorrido borrado.
    if (recorridosMain.problema) {
      hallazgos.push({
        tipo: "cambia-conducta-archivo",
        clave: "apps/web/e2e",
        archivo: "apps/web/e2e",
        mensaje: `Los recorridos de main no se pueden listar con el código del PR: ${recorridosMain.problema.split("\n").slice(0, 2).join(" ")}`,
      });
    }
    if (recorridosDeMain.problema === null && recorridosDeMain.ids !== null) {
      // Si el PR ya no tiene con qué listarlos (borró la configuración y los recorridos), no es que
      // no haya nada que comparar: desaparecen todos.
      const idsDeRecorridos = recorridosPunta.ids ?? new Set();
      const faltanRecorridos = [...recorridosDeMain.ids]
        .filter((id) => {
          const separador = id.indexOf(" :: ");
          const archivo = id.slice(0, separador);
          return !idsDeRecorridos.has(
            `${renombres.get(archivo) ?? archivo} :: ${id.slice(separador + 4)}`,
          );
        })
        .map((id) => ({
          id,
          archivo: id.slice(0, id.indexOf(" :: ")),
          nombre: id.slice(id.indexOf(" :: ") + 4),
          mensaje: "",
        }));
      hallazgos.push(
        ...hallazgosPorArchivo(
          faltanRecorridos,
          "quita",
          "quita-archivo",
          "Un recorrido de main desaparece",
        ),
      );
      informe.push(
        `Recorridos: ${recorridosDeMain.ids.size} en main, ${idsDeRecorridos.size} en el PR`,
      );
    }

    // C: las pruebas nuevas o cambiadas contra el código de main. De aquí salen las cifras "N de M
    // fallan con main" y las pruebas que también pasan sin el cambio (K1, ADR 0139): como de esto
    // depende el resultado, no poder correrlas o leerlas es rojo.
    fase("C: las pruebas nuevas o cambiadas contra el código de main");
    const delPR = new Map();
    const archivosC = new Map();
    const nodeC = [];
    let recorridosSinMirar = 0;
    // Archivos de prueba del PR que no son de un paquete con vitest ni de node:test de `scripts/` o
    // `deploy/` (por ejemplo, `deploy/server/…`): la compuerta no los corre en ningún paso, y el
    // resumen lo dice en vez de contarlos como si no existieran.
    const sinCorrer = [];
    for (const c of cambios) {
      if (c.estado === "D" || !esArchivoDePrueba(c.ruta)) continue;
      if (esRecorrido(c.ruta)) {
        recorridosSinMirar += 1;
        continue;
      }
      if (esPruebaDeNode(c.ruta)) {
        delPR.set(c.ruta, c);
        nodeC.push(c.ruta);
        continue;
      }
      const paquete = paqueteDe(c.ruta, paquetesPunta);
      if (paquete === null) {
        sinCorrer.push(c.ruta);
        continue;
      }
      delPR.set(c.ruta, c);
      const lista = archivosC.get(paquete) ?? [];
      lista.push(c.ruta.slice(paquete.length + 1));
      archivosC.set(paquete, lista);
    }
    // De un paquete que main no tiene (ni un archivo en su carpeta) no hay código de main contra el
    // cual correr sus pruebas: se dice y no se corre aquí; en P ya corrieron. Tampoco están
    // en el árbol C. Uno que main sí tiene y cuyo package.json no se puede leer es rojo: no
    // es lo mismo que no existir.
    const sinMain = [];
    const archivosSinMain = new Map();
    for (const paquete of [...archivosC.keys()]) {
      if (paquetesNuevos.has(paquete)) {
        sinMain.push(paquete);
        archivosSinMain.set(
          paquete,
          (archivosC.get(paquete) ?? []).map((a) => `${paquete}/${a}`),
        );
        archivosC.delete(paquete);
        continue;
      }
      try {
        JSON.parse(readFileSync(join(arbolC, paquete, "package.json"), "utf8"));
      } catch (error) {
        rojos.push(
          `C: ${paquete} existe en main y su package.json no se puede leer ahí: ${error.message}`,
        );
        archivosC.delete(paquete);
      }
    }
    for (const paquete of sinMain) {
      informe.push(
        `C: ${paquete} no existe en main, así que no hay código de main contra el cual correr sus ` +
          "pruebas (corren en P, con las reglas de la compuerta)",
      );
    }
    // Que corren en P se comprueba, no se supone: la configuración de vitest de un paquete nuevo
    // no se declara (`estatica.mjs`), y con un `exclude` o un `include` dejaría fuera una prueba del
    // PR sin que nada lo dijera. Se mira el informe de P, no el texto de la configuración. Un paquete
    // que no terminó en P o cuya corrida tuvo un problema ya es rojo por eso.
    for (const paquete of sinMain) {
      const corridaP = corridasP[paquetesPunta.indexOf(paquete)];
      if (corridaP === undefined || corridaP.problema || corridaP.noTermino) continue;
      const corrieron = new Set([
        ...corridaP.pruebas.map((p) => p.archivo),
        ...corridaP.archivosFallidos.map((f) => f.archivo),
      ]);
      for (const archivo of archivosSinMain.get(paquete) ?? []) {
        if (!corrieron.has(archivo)) {
          rojos.push(
            `${archivo} es una prueba del PR en un paquete que main no tiene y no corrió en P ` +
              "(¿la deja fuera la configuración de vitest del paquete?; no se puede declarar)",
          );
        }
      }
    }
    if (delPR.size > 0) {
      // La corrida con main que se cuelga o sale mal sin decir qué falló es lo que hace la prueba
      // de un arreglo de un cuelgue o de un error sin atrapar: no se sabe cuáles pasan, así que se
      // declara por archivo, con su razón. No poder leer nada, en cambio, no se declara.
      const sinSaberArchivos = new Set();
      const sinSaber = (archivo, motivo) => {
        sinSaberArchivos.add(archivo);
        hallazgos.push({
          tipo: "igual-con-main-archivo",
          clave: archivo,
          archivo,
          mensaje: `No se pudo saber qué pruebas de ${archivo} pasan con el código de main: ${motivo}`,
        });
      };
      // Una prueba de un paquete que main tiene y que nombra lo del lado de las pruebas de un
      // paquete que main no tiene falla en C porque eso no llegó al árbol, no por el código
      // de main: no cuenta como que falla con main, y el PR dice su razón (ADR 0179). No se corre.
      const sinJuzgar = pruebasSinJuzgar({
        arbol: cabeza,
        pruebas: [...[...archivosC].flatMap(([p, as]) => as.map((a) => `${p}/${a}`)), ...nodeC],
        // Los apoyos que el PR agrega o cambia. Ni otras pruebas ni lo de `e2e/`: C no corre
        // recorridos, y lo que solo ellos usan no cambia lo que C juzga.
        cambiados: cambios
          .filter(
            (c) =>
              c.estado !== "D" &&
              esDelLadoDePruebas(c.ruta) &&
              !esArchivoDePrueba(c.ruta) &&
              !/(^|\/)e2e\//.test(c.ruta) &&
              !paquetesNuevos.has(carpetaDePaquete(c.ruta)),
          )
          .map((c) => c.ruta),
        paquetesNuevos,
        archivosPr: new Set(archivosPunta),
      });
      for (const [archivo, motivo] of sinJuzgar.pruebas) sinSaber(archivo, motivo);
      for (const { archivo, motivo } of sinJuzgar.apoyos) {
        hallazgos.push({
          tipo: "igual-con-main-archivo",
          clave: archivo,
          archivo,
          mensaje: motivo,
        });
      }
      for (const [paquete, archivos] of [...archivosC]) {
        const quedan = archivos.filter((a) => !sinJuzgar.pruebas.has(`${paquete}/${a}`));
        if (quedan.length === 0) archivosC.delete(paquete);
        else archivosC.set(paquete, quedan);
      }
      const nodeAJuzgar = nodeC.filter((a) => !sinJuzgar.pruebas.has(a));
      const salidaC = join(tmp, "salida-c");
      const trabajosC = [...archivosC];
      const corridasC = await enParalelo(
        trabajosC.map(
          ([paquete, archivos]) =>
            () =>
              correrVitest({
                arbol: arbolC,
                paquete,
                archivos,
                fase: "C",
                conLugar: true,
                carpetaSalida: salidaC,
                env,
              }),
        ),
        PARALELO,
      );
      const marcadas = [];
      const mirar = ({ archivo, pruebas, enMain }) => {
        const cambio = delPR.get(archivo);
        const tocada =
          cambio.estado === "A"
            ? () => true
            : lineasTocadas({
                cwd: arbol,
                main,
                punta,
                ruta: archivo,
                anterior: cambio.anterior,
              });
        marcadas.push(...pasanConMain({ pruebas, enMain, tocada }));
      };
      // El nombre que una prueba tenía en main: su archivo pudo moverse.
      const idEnMain = (p) => `${delPR.get(p.archivo)?.anterior ?? p.archivo} :: ${p.nombre}`;
      let noPasan = 0;
      let noCargan = 0;
      // Las de node:test se cuentan por lo que corrió en P: un archivo que no carga con el código de
      // main deja una sola falla, la del archivo, y no sus pruebas.
      const deNodeEnP = (archivo) => pruebasNodeP.filter((p) => p.archivo === archivo);
      const totalNode = nodeC.reduce((suma, archivo) => suma + deNodeEnP(archivo).length, 0);
      corridasC.forEach((corrida, i) => {
        const [paquete, archivos] = trabajosC[i];
        // Aquí una prueba que falla con el código de main es lo esperado: no es una caída.
        anotarCaida("C", paquete, corrida, { fallasCuentan: false });
        if (corrida.noTermino || corrida.sinExplicacion) {
          const motivo = corrida.noTermino
            ? motivoDeNoTermino(paquete, [corrida.noTermino])
            : corrida.problema.split("\n")[0];
          avisos.push(...(corrida.noTermino?.avisos ?? []));
          for (const a of archivos) sinSaber(`${paquete}/${a}`, motivo);
          return;
        }
        if (corrida.problema) {
          rojos.push(
            `No se pudo mirar qué pruebas pasan con el código de main: ${corrida.problema}`,
          );
          return;
        }
        const rotos = new Set(corrida.archivosFallidos.map((f) => f.archivo));
        for (const archivo of archivos.map((a) => `${paquete}/${a}`)) {
          const pruebas = corrida.pruebas.filter((p) => p.archivo === archivo);
          if (rotos.has(archivo)) {
            noCargan += pruebasP.filter((p) => p.archivo === archivo).length;
          } else if (pruebas.length === 0) {
            rojos.push(
              `${archivo}: al correrlo contra el código de main no dejó ninguna prueba ni una falla: no se pudo mirar`,
            );
          }
          noPasan += pruebas.filter((p) => p.estado === "failed").length;
          mirar({ archivo, pruebas, enMain: (p) => idsMain.has(idEnMain(p)) });
        }
      });
      if (nodeAJuzgar.length > 0) {
        const {
          pruebas,
          problemas,
          incompletas,
          archivos: archivosNodeC,
        } = await correrNode({
          arbol: arbolC,
          archivos: nodeAJuzgar,
          env,
          conLineas: true,
          carpetaSalida: join(tmp, "salida-node-c"),
        });
        // Como en vitest: aquí una prueba que falla con el código de main es lo esperado.
        anotarCaidasNode("C", archivosNodeC, { fallasCuentan: false });
        for (const { archivo, problema } of incompletas) {
          sinSaber(archivo, problema.split("\n")[0]);
        }
        const declarables = new Set(incompletas.map((i) => i.problema));
        rojos.push(
          ...problemas
            .filter((p) => !declarables.has(p))
            .map((p) => `No se pudo mirar qué pruebas pasan con el código de main: ${p}`),
        );
        for (const archivo of nodeAJuzgar) {
          if (incompletas.some((i) => i.archivo === archivo)) continue;
          const enC = pruebas.filter((p) => p.archivo === archivo);
          const nombresP = new Set(deNodeEnP(archivo).map((p) => p.nombre));
          // No cargó: con el código de main no corrió ninguna de las pruebas que corrieron en P
          // (node deja en su lugar una falla con el nombre del archivo). Cuenta las suyas, no esa.
          if (nombresP.size > 0 && !enC.some((p) => nombresP.has(p.nombre))) {
            noCargan += nombresP.size;
            continue;
          }
          noPasan += enC.filter((p) => p.estado === "failed").length;
          mirar({ archivo, pruebas: enC, enMain: (p) => idsNodeMain.has(idEnMain(p)) });
        }
      }
      for (const archivo of [...archivosSinMain.values()].flat())
        noCargan += pruebasP.filter((p) => p.archivo === archivo).length;
      hallazgos.push(
        ...hallazgosPorArchivo(
          marcadas.map((p) => {
            const donde = `${p.archivo}:${p.linea} (${p.motivo})`;
            return { ...p, mensaje: donde, donde };
          }),
          "igual-con-main",
          "igual-con-main-archivo",
          "Una prueba nueva o cambiada también pasa con el código de main",
        ),
      );
      const totalM = pruebasP.filter((p) => delPR.has(p.archivo)).length + totalNode;
      const sinSaberPruebas = [...pruebasP, ...pruebasNodeP].filter((p) =>
        sinSaberArchivos.has(p.archivo),
      ).length;
      informe.push(
        `Cifras (las calcula la compuerta; no las escribas en el PR): ${totalM} pruebas en archivos nuevos o cambiados; ` +
          `con el código de main fallan ${noPasan + noCargan} (${noCargan} porque su archivo no carga o su paquete no está en main, ${noPasan} por una aserción); ` +
          `de ${sinSaberPruebas} no se pudo saber (se declaran por archivo); ` +
          `nuevas o cambiadas que también pasan: ${marcadas.length}`,
      );
    } else {
      informe.push(
        sinCorrer.length === 0
          ? "Cifras: el PR no agrega ni cambia archivos de prueba de vitest ni de node:test."
          : "Cifras: el PR no agrega ni cambia archivos de prueba que la compuerta corra.",
      );
    }
    if (sinCorrer.length > 0) {
      informe.push(
        `Archivos de prueba nuevos o cambiados que la compuerta no corre (ni contra el código de main ni con carga): ${sinCorrer.length}: ${sinCorrer.slice(0, 10).join(", ")}${sinCorrer.length > 10 ? ", …" : ""}`,
      );
    }
    if (recorridosSinMirar > 0) {
      informe.push(
        `Recorridos nuevos o cambiados que no se corrieron contra el código de main: ${recorridosSinMirar} archivo(s)`,
      );
    }

    // Los archivos de prueba nuevos o cambiados se corren una vez más, solos y con la máquina
    // cargada (K2, ADR 0139). Va al final: la carga no puede alterar los pasos de antes.
    fase("Las pruebas nuevas o cambiadas con la máquina cargada");
    // La última corrida es la de los archivos del PR: lo que quede después de ella es suyo (K3).
    const residuos = await vigilarResiduos({
      arbol,
      env,
      conBase: declaraPg(base, archivosMain),
      raices: [arbol, tmp],
    });
    const conCarga = await correrConCarga({
      arbol,
      env,
      archivos: [...delPR.keys()],
      paquetes: paquetesPunta,
      // Un paquete que en P no terminó o no se pudo correr ya es rojo: con carga no se vuelve a
      // esperar su tope.
      yaEnRojo: new Set(
        paquetesPunta.filter((_, i) => corridasP[i].noTermino || corridasP[i].problema),
      ),
      pruebasDeAntes: [...pruebasP, ...pruebasNodeP],
      carpetaSalida: join(tmp, "salida-carga"),
      anotarNoTermino,
      anotarCaida,
      anotarCaidasNode,
      corrieron: corrieronConCarga,
    });
    rojos.push(...conCarga.rojos);
    hallazgos.push(...conCarga.hallazgos);
    informe.push(conCarga.informe);
    if (recorridosSinMirar > 0) {
      informe.push(
        `Recorridos que no se corrieron con la máquina cargada: ${recorridosSinMirar} archivo(s)`,
      );
    }

    fase("Sin residuos");
    const dejado = await residuos.terminar();
    rojos.push(...dejado.rojos);
    hallazgos.push(...dejado.hallazgos);
    informe.push(dejado.informe);

    // De un paquete que no terminó no se sabe qué pruebas desaparecen ni cuáles cambian de conducta:
    // lo que el PR declaró de él no queda "sin uso" por eso (el resultado ya es rojo por el paquete).
    for (const declaracion of declaraciones) {
      const sinSaber = [...noTerminaron.keys(), ...paquetesSinInforme];
      if (sinSaber.some((paquete) => declaracion.clave.startsWith(`${paquete}/`))) {
        declaracion.usada = true;
      }
    }
    if (noTerminaron.size > 0) informe.push(`Paquetes que no terminaron: ${noTerminaron.size}`);
    for (const d of usarLasDeCarga(declaraciones, corrieronConCarga)) {
      informe.push(
        `Declaración de carga que vale aunque la prueba pase esta vez: ${d.tipo}: ${d.clave}`,
      );
    }
    const { rojos: sinDeclarar, declarados, sinUso } = cruzar(hallazgos, declaraciones);
    const motivos = [...motivosDeNoTermino(), ...rojos, ...sinDeclarar, ...sinUso];
    // Lo que cayó se guarda solo si el resultado es rojo, y antes de borrar la carpeta temporal.
    if (motivos.length > 0 && caidas.length > 0) motivos.push(guardarCaidas(caidas, opciones));
    return cerrar(motivos, declarados, avisos, informe, inicio);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/**
 * Corre otra vez los archivos de prueba del PR, de vitest y de node:test, mientras un proceso por
 * núcleo ocupa la máquina. Lo que falla así y pasaba antes depende de la carga y se declara. No
 * haber podido cargar la máquina, correr o leer es rojo y no se declara.
 */
async function correrConCarga({
  arbol,
  env,
  archivos,
  paquetes,
  yaEnRojo,
  pruebasDeAntes,
  carpetaSalida,
  anotarNoTermino,
  anotarCaida,
  anotarCaidasNode,
  corrieron,
}) {
  const rojos = [];
  const hallazgos = [];
  const deNode = archivos.filter(esPruebaDeNode);
  const porPaquete = new Map();
  for (const ruta of archivos.filter((r) => !esPruebaDeNode(r))) {
    const paquete = paqueteDe(ruta, paquetes);
    if (paquete === null || yaEnRojo.has(paquete)) continue;
    porPaquete.set(paquete, [...(porPaquete.get(paquete) ?? []), ruta.slice(paquete.length + 1)]);
  }
  const mirados = [
    ...[...porPaquete].flatMap(([paquete, lista]) => lista.map((a) => `${paquete}/${a}`)),
    ...deNode,
  ];
  if (mirados.length === 0) {
    return {
      rojos,
      hallazgos,
      informe: "Con carga: el PR no agrega ni cambia archivos de prueba que correr",
    };
  }
  let carga;
  try {
    carga = await arrancarCarga({ env });
  } catch (error) {
    rojos.push(`No se pudo cargar la máquina, así que nada se probó con carga: ${error.message}`);
    return { rojos, hallazgos, informe: "Con carga: no corrió" };
  }
  limpiezas.push(carga.detener);
  const noPudo = (motivo) => rojos.push(`No se pudo correr con la máquina cargada: ${motivo}`);
  const fallan = [];
  const noCargan = [];
  const juzgar = (archivo, corridas, roto) => {
    const antes = pruebasDeAntes.filter((p) => p.archivo === archivo);
    const ahora = corridas.filter((p) => p.archivo === archivo);
    if (roto !== undefined) {
      noCargan.push({ archivo, mensaje: roto });
      corrieron.archivos.add(archivo);
      for (const p of antes) corrieron.pruebas.add(p.id);
      return;
    }
    const idsAhora = new Set(ahora.map((p) => p.id));
    const faltan = antes.filter((p) => !idsAhora.has(p.id));
    if (ahora.length === 0 || faltan.length > 0) {
      noPudo(
        ahora.length === 0
          ? `${archivo} no dejó ninguna prueba ni una falla`
          : `en ${archivo} faltan ${faltan.length} pruebas que sí corrieron sin carga (la primera: ${faltan[0].nombre})`,
      );
      return;
    }
    corrieron.archivos.add(archivo);
    const pasaban = new Set(antes.filter((p) => p.estado === "passed").map((p) => p.id));
    for (const p of ahora) {
      corrieron.pruebas.add(p.id);
      // Lo que ya fallaba sin carga está dicho arriba.
      if (p.estado !== "passed" && pasaban.has(p.id)) fallan.push(p);
    }
  };
  try {
    const trabajos = [...porPaquete];
    const corridas = await enParalelo(
      trabajos.map(
        ([paquete, lista]) =>
          () =>
            correrVitest({ arbol, paquete, archivos: lista, fase: "carga", carpetaSalida, env }),
      ),
      PARALELO,
    );
    corridas.forEach((corrida, i) => {
      const [paquete, lista] = trabajos[i];
      anotarCaida("carga", paquete, corrida);
      if (corrida.noTermino) {
        anotarNoTermino(corrida.noTermino, null);
        return;
      }
      if (corrida.problema) {
        noPudo(corrida.problema);
        return;
      }
      rojos.push(...corrida.apagadas);
      for (const archivo of lista.map((a) => `${paquete}/${a}`)) {
        const roto = corrida.archivosFallidos.find((f) => f.archivo === archivo);
        juzgar(archivo, corrida.pruebas, roto?.mensaje);
      }
    });
    if (deNode.length > 0) {
      const {
        pruebas,
        problemas,
        incompletas,
        archivos: archivosNode,
      } = await correrNode({
        arbol,
        archivos: deNode,
        env,
        carpetaSalida: join(carpetaSalida, "node"),
      });
      anotarCaidasNode("carga", archivosNode);
      for (const problema of problemas) noPudo(problema);
      const sinLeer = new Set(incompletas.map((i) => i.archivo));
      for (const archivo of deNode) {
        if (!sinLeer.has(archivo)) juzgar(archivo, pruebas, undefined);
      }
    }
    // Un proceso de carga que se murió a mitad deja la máquina menos cargada de lo que se dice.
    if (!carga.entera()) {
      rojos.push("La carga no se mantuvo hasta el final: un proceso de carga se murió antes");
    }
  } finally {
    carga.detener();
  }
  hallazgos.push(
    ...hallazgosPorArchivo(
      fallan,
      "falla-con-carga",
      "falla-con-carga-archivo",
      "Una prueba nueva o cambiada falla con la máquina cargada",
    ),
    ...noCargan.map(({ archivo, mensaje }) => ({
      tipo: "falla-con-carga-archivo",
      clave: archivo,
      archivo,
      mensaje: `Con la máquina cargada ${archivo} no carga, o falla uno de sus ganchos: ${mensaje.split("\n")[0]}`,
    })),
  );
  return {
    rojos,
    hallazgos,
    informe: `Con carga (${carga.cuantos} procesos): ${corrieron.archivos.size} de ${mirados.length} archivos corridos; ${fallan.length} pruebas fallan solo así`,
  };
}

function cerrar(rojos, declarados, avisos, informe, inicio) {
  console.log("\n== Resumen de la compuerta de pruebas ==");
  for (const linea of informe) console.log(`  ${linea}`);
  for (const aviso of avisos) console.log(`  Aviso: ${aviso}`);
  if (declarados.length > 0) {
    console.log(
      `  DECLARA ${declarados.length} cambio(s) a propósito (quien revisa debe leer sus razones):`,
    );
    for (const { hallazgo, declaracion } of declarados) {
      console.log(`    - ${declaracion.tipo}: ${hallazgo.clave} | ${declaracion.razon}`);
    }
  }
  console.log(`  Tiempo: ${Math.round((Date.now() - inicio) / 1000)} s`);
  if (rojos.length === 0) {
    console.log("RESULTADO DE LA COMPUERTA: VERDE");
    return 0;
  }
  console.log(`\nMotivos del rojo (${rojos.length}):`);
  for (const rojo of rojos) console.log(`  * ${rojo}`);
  console.log("RESULTADO DE LA COMPUERTA: ROJO");
  return 1;
}

ejecutar().then(
  (codigo) => process.exit(codigo),
  (error) => {
    console.error(`La compuerta no pudo correr: ${error instanceof Error ? error.stack : error}`);
    process.exit(2);
  },
);
