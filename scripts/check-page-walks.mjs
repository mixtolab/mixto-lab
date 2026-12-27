// Cada pantalla de la app tiene un recorrido que la abre, también con el ancho de un teléfono
// (clase K4, ADR 0140).
//
// Uso: node scripts/check-page-walks.mjs
// Una pantalla es un `page.tsx` de `apps/web/src/app`. Un recorrido la abre si un `*.spec.ts` de
// `apps/web/e2e` navega a su dirección o la comprueba (`goto`, `waitForURL`, `toHaveURL`), en el
// mismo archivo o en una función que llama. La dirección se lee de lo escrito: texto, plantilla,
// expresión regular o una constante de los recorridos; lo que no se sabe antes de correr vale como
// un segmento cualquiera, y una dirección que es de otra pantalla más precisa no cuenta. Es en
// teléfono lo que pasa donde un `test.use({ viewport })` o un `setViewportSize` de ancho
// `ANCHO_DE_TELEFONO` o menos está en efecto.
// Las excepciones, con su razón, van en `apps/web/e2e/sin-recorrido.json`. También da rojo si no
// puede mirar (K14): no hay pantallas o recorridos, un archivo no se lee o sus llaves no calzan, un
// ancho no es un número escrito, o la lista de excepciones no se entiende.
import { readdirSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { llamadoDirecto } from "../deploy/llamado-directo.mjs";
import { finDeRegex, sinComentarios } from "./check-advisory-locks.mjs";

const APP = "apps/web/src/app";
const E2E = "apps/web/e2e";
const LISTA = `${E2E}/sin-recorrido.json`;
const ANCHO_DE_TELEFONO = 480;
const CLASES = ["sinRecorrido", "sinTelefono"];
/** Lo que no se sabe antes de correr: una variable dentro de una plantilla. */
const CUALQUIERA = "¤";

/**
 * El mismo texto, con el interior de cadenas, plantillas y expresiones regulares en blanco: así
 * las llaves, los paréntesis y los nombres que quedan son de código.
 */
export function soloCodigo(texto) {
  const salida = [...texto];
  const tapar = (desde, hasta) => {
    for (let k = desde; k < hasta; k += 1) if (salida[k] !== "\n") salida[k] = " ";
  };
  /** Devuelve dónde termina el código que empieza en `i`: el final o la `}` que cierra un `${`. */
  const codigo = (i, enPlantilla) => {
    let abiertas = 0;
    while (i < texto.length) {
      const c = texto[i];
      if (c === "'" || c === '"') {
        let j = i + 1;
        while (j < texto.length && texto[j] !== c && texto[j] !== "\n") {
          j += texto[j] === "\\" ? 2 : 1;
        }
        tapar(i + 1, j);
        i = j + 1;
        continue;
      }
      if (c === "`") {
        const fin = plantilla(i + 1);
        tapar(i + 1, fin);
        i = fin + 1;
        continue;
      }
      if (c === "/") {
        const fin = finDeRegex(texto, i, texto.slice(Math.max(0, i - 40), i));
        if (fin !== -1) {
          tapar(i + 1, fin);
          i = fin + 1;
          continue;
        }
      }
      if (c === "{") abiertas += 1;
      if (c === "}") {
        if (enPlantilla && abiertas === 0) return i;
        abiertas -= 1;
      }
      i += 1;
    }
    return i;
  };
  const plantilla = (i) => {
    while (i < texto.length && texto[i] !== "`") {
      if (texto[i] === "\\") i += 2;
      else if (texto[i] === "$" && texto[i + 1] === "{") i = codigo(i + 2, true) + 1;
      else i += 1;
    }
    return i;
  };
  codigo(0, false);
  return salida.join("");
}

const PAREJA = { "}": "{", ")": "(", "]": "[" };

/** Los bloques `{…}` de un código tapado, o nulo si llaves y paréntesis no calzan. */
function bloquesDe(tapado) {
  const abiertos = [];
  const bloques = [];
  for (let i = 0; i < tapado.length; i += 1) {
    const c = tapado[i];
    if (c === "{" || c === "(" || c === "[") abiertos.push([c, i]);
    else if (c in PAREJA) {
      const [abre, desde] = abiertos.pop() ?? [];
      if (abre !== PAREJA[c]) return null;
      if (c === "}") bloques.push([desde, i]);
    }
  }
  return abiertos.length === 0 ? bloques : null;
}

/** El fin del bloque más chico que contiene `i`, o el del archivo. */
function bloqueDe(bloques, i, largo) {
  let mejor = [0, largo];
  for (const [a, b] of bloques) {
    if (a < i && i < b && b - a < mejor[1] - mejor[0]) mejor = [a, b];
  }
  return mejor;
}

/**
 * El bloque del cuerpo de la función que empieza en `desde`: el primero que abre después de cerrar
 * sus parámetros y fuera de los `<…>` de lo que devuelve.
 */
function cuerpoDeFuncion(tapado, bloques, desde) {
  let hondo = 0;
  let cierra = tapado.indexOf("(", desde);
  for (; cierra < tapado.length; cierra += 1) {
    if (tapado[cierra] === "(") hondo += 1;
    if (tapado[cierra] === ")") hondo -= 1;
    if (hondo === 0) break;
  }
  const cuantos = (texto, signo) => texto.split(signo).length - 1;
  return bloques
    .filter(([a]) => a > cierra)
    .sort((x, y) => x[0] - y[0])
    .find(([a]) => {
      const antes = tapado.slice(cierra, a).replaceAll("=>", "");
      return cuantos(antes, "<") === cuantos(antes, ">");
    });
}

/** El primer argumento de la llamada cuyo `(` está en `abre`. */
function primerArgumento(modulo, abre) {
  let hondo = 0;
  for (let i = abre; i < modulo.tapado.length; i += 1) {
    const c = modulo.tapado[i];
    if ("([{".includes(c)) hondo += 1;
    else if (")]}".includes(c)) hondo -= 1;
    if (hondo === 0 || (hondo === 1 && c === ",")) return modulo.texto.slice(abre + 1, i).trim();
  }
  return "";
}

/** Un módulo de los recorridos: sus bloques, anchos, navegaciones, funciones y constantes. */
export function leerModulo(ruta, original) {
  const texto = sinComentarios(original, false);
  const tapado = soloCodigo(texto);
  const problemas = [];
  const linea = (i) => texto.slice(0, i).split("\n").length;
  const bloques = bloquesDe(tapado);
  if (bloques === null) {
    problemas.push(`${ruta}:1: no se puede leer: sus llaves y paréntesis no calzan`);
    return { ruta, problemas };
  }
  const modulo = { ruta, texto, tapado, problemas, linea };

  // Tramos con un ancho puesto: `[desde, hasta, esTelefono]`.
  const anchos = [];
  for (const m of tapado.matchAll(/\b(test\.use|setViewportSize)\s*\(/g)) {
    const abre = m.index + m[0].length - 1;
    const dentro = primerArgumento(modulo, abre);
    const esUse = m[1] === "test.use";
    if (esUse && /\.\.\.|\bdevices\b|\bisMobile\b/.test(dentro)) {
      problemas.push(`${ruta}:${linea(m.index)}: \`test.use\` con un aparato que no se puede leer`);
      continue;
    }
    if (esUse && !/\bviewport\b/.test(dentro)) continue;
    const ancho = /\bwidth:\s*(\d+)\b/.exec(dentro)?.[1];
    if (ancho === undefined) {
      problemas.push(`${ruta}:${linea(m.index)}: el ancho de la ventana no es un número escrito`);
      continue;
    }
    const [desde, hasta] = bloqueDe(bloques, m.index, texto.length);
    anchos.push([esUse ? desde : m.index, hasta, Number(ancho) <= ANCHO_DE_TELEFONO]);
  }
  // Manda el tramo que empieza más adentro: el último ancho puesto antes de `i`.
  modulo.enTelefono = (i) =>
    anchos
      .filter(([a, b]) => a <= i && i <= b)
      .sort((x, y) => x[0] - y[0])
      .at(-1)?.[2] ?? false;

  modulo.navegaciones = [];
  for (const m of tapado.matchAll(/\.(goto|waitForURL|toHaveURL)\s*\(/g)) {
    if (/\.not\s*$/.test(tapado.slice(0, m.index))) continue;
    const argumento = primerArgumento(modulo, m.index + m[0].length - 1);
    modulo.navegaciones.push({ indice: m.index, forma: m[1], argumento });
  }

  modulo.funciones = new Map();
  for (const m of tapado.matchAll(/^(?:export\s+)?(?:async\s+)?function\s+(\w+)/gm)) {
    const cuerpo = cuerpoDeFuncion(tapado, bloques, m.index);
    if (cuerpo) modulo.funciones.set(m[1], cuerpo);
  }

  modulo.constantes = new Map();
  for (const m of texto.matchAll(/\bconst\s+(\w+)\s*=\s*(`[^`]*`|"[^"\n]*")\s*;/g)) {
    modulo.constantes.set(m[1], m[2].slice(1, -1));
  }

  modulo.importados = new Map();
  for (const m of texto.matchAll(/\bimport\s*\{([^}]*)\}\s*from\s*"(\.[^"]*)"/g)) {
    const destino = `${posix.join(posix.dirname(ruta), m[2])}.ts`;
    for (const parte of m[1].split(",")) {
      const [nombre, alias] = parte.trim().split(/\s+as\s+/);
      if (nombre) modulo.importados.set(alias ?? nombre, { destino, nombre });
    }
  }
  return modulo;
}

/** Cambia cada `${…}` por el valor de la constante que nombra, o por `CUALQUIERA`. */
function resolver(plantilla, modulo, modulos, hondo = 0) {
  return plantilla.replace(/\$\{([^{}]*(?:\{[^{}]*\}[^{}]*)*)\}/g, (_, dentro) => {
    const valor = hondo < 5 ? constante(dentro.trim(), modulo, modulos) : null;
    return valor === null ? CUALQUIERA : resolver(valor.texto, valor.modulo, modulos, hondo + 1);
  });
}

function constante(nombre, modulo, modulos) {
  if (modulo.constantes.has(nombre)) return { texto: modulo.constantes.get(nombre), modulo };
  const importado = modulo.importados.get(nombre);
  const otro = importado && modulos.get(importado.destino);
  return otro ? constante(importado.nombre, otro, modulos) : null;
}

/**
 * Qué direcciones dice una navegación: `(muestra) => boolean`, o nulo si no se sabe leer (una
 * variable o una función: no cuenta como visita).
 */
function lector({ forma, argumento }, modulo, modulos) {
  let regex = /^\/((?:\\.|\[(?:\\.|[^\]])*\]|[^/\\[])+)\/[a-z]*$/.exec(argumento)?.[1];
  const nueva = /^new RegExp\(\s*(`[\s\S]*`|"[^"]*")\s*\)$/.exec(argumento)?.[1];
  if (nueva !== undefined) {
    regex = resolver(nueva.slice(1, -1), modulo, modulos).replaceAll(CUALQUIERA, "[^/?#]+");
  }
  if (regex !== undefined) {
    // Tiene que llegar al final de la dirección: `/\/login/` no abre `/login/link`.
    const expresion = new RegExp(regex);
    return {
      regex: (direccion) => {
        const m = expresion.exec(direccion);
        return m !== null && m.index + m[0].length === direccion.length;
      },
    };
  }
  let texto = /^(["`])([\s\S]*)\1$/.exec(argumento)?.[2];
  if (texto === undefined) {
    const valor = constante(argumento, modulo, modulos);
    if (valor === null) return null;
    texto = resolver(valor.texto, valor.modulo, modulos);
  } else texto = resolver(texto, modulo, modulos);
  // En `waitForURL` y `toHaveURL` un `**` es un comodín: solo vale al principio o al final.
  if (forma !== "goto") texto = texto.replace(/^\*\*/, "").replace(/\*\*$/, "");
  // Lo que va antes de la primera barra es el servidor.
  texto = texto.replace(/^(?:https?:\/\/[^/]*|¤)(?=\/)/, "").replace(/[?#].*$/s, "");
  if (!texto.startsWith("/") || texto.includes("*")) return null;
  return { camino: texto };
}

/** La dirección de una pantalla: sin grupos `(…)`, con sus segmentos. */
function segmentosDe(archivo) {
  return archivo
    .split("/")
    .slice(0, -1)
    .filter((s) => !/^\(.*\)$/.test(s));
}

const esVariable = (segmento) => segmento.startsWith("[");

/** La pantalla que sirve un camino escrito: la que más segmentos fijos tiene, como en Next. */
function pantallaDe(camino, pantallas) {
  const partes = camino.split("/").filter((s) => s !== "");
  const calzan = pantallas.filter(
    ({ segmentos }) =>
      segmentos.length === partes.length &&
      segmentos.every((s, i) => esVariable(s) || s === partes[i]),
  );
  const fijos = (p) => p.segmentos.map((s) => (esVariable(s) ? "0" : "1")).join("");
  return calzan.sort((a, b) => fijos(b).localeCompare(fijos(a)))[0];
}

/** Una dirección de ejemplo de la pantalla, para probarle una expresión regular. */
const muestraDe = ({ segmentos }) =>
  `http://app.test/${segmentos
    .map((s) =>
      s === "[slug]" ? "espacio" : esVariable(s) ? "0a1b2c3d-0000-4000-8000-00000000000f" : s,
    )
    .join("/")}`;

function abiertasPor(navegacion, modulo, modulos, pantallas) {
  const leido = lector(navegacion, modulo, modulos);
  if (leido === null) return [];
  if (leido.regex) return pantallas.filter((p) => leido.regex(muestraDe(p)));
  const pantalla = pantallaDe(leido.camino, pantallas);
  return pantalla ? [pantalla] : [];
}

/** Las visitas de un recorrido: lo que navega él y lo de las funciones que llama. */
function visitasDe(spec, modulos, pantallas, visitar) {
  for (const n of spec.navegaciones) {
    for (const p of abiertasPor(n, spec, modulos, pantallas)) visitar(p, spec.enTelefono(n.indice));
  }
  const vistas = new Set();
  const seguir = (modulo, desde, hasta, telefonoDeAfuera) => {
    for (const m of modulo.tapado.slice(desde, hasta).matchAll(/(?<![.\w])(\w+)\s*\(/g)) {
      if (/function\s+$/.test(modulo.tapado.slice(0, desde + m.index))) continue;
      const importado = modulo.importados.get(m[1]);
      const destino = importado ? modulos.get(importado.destino) : modulo;
      const nombre = importado?.nombre ?? m[1];
      const cuerpo = destino?.funciones.get(nombre);
      if (!cuerpo) continue;
      const telefono = telefonoDeAfuera || modulo.enTelefono(desde + m.index);
      const clave = `${destino.ruta} ${nombre} ${telefono}`;
      if (vistas.has(clave)) continue;
      vistas.add(clave);
      for (const n of destino.navegaciones) {
        if (n.indice < cuerpo[0] || n.indice > cuerpo[1]) continue;
        for (const p of abiertasPor(n, destino, modulos, pantallas)) {
          visitar(p, telefono || destino.enTelefono(n.indice));
        }
      }
      seguir(destino, cuerpo[0], cuerpo[1], telefono);
    }
  };
  seguir(spec, 0, spec.tapado.length, false);
}

function leerExcepciones(texto, problemas) {
  let lista;
  try {
    lista = JSON.parse(texto);
  } catch (error) {
    problemas.push(`${LISTA}:1: no es JSON: ${error.message}`);
    return null;
  }
  const esObjeto = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
  const bien =
    esObjeto(lista) &&
    Object.keys(lista).sort().join() === [...CLASES].sort().join() &&
    CLASES.every(
      (c) =>
        esObjeto(lista[c]) &&
        Object.values(lista[c]).every((r) => typeof r === "string" && r.trim() !== ""),
    );
  if (!bien) {
    problemas.push(
      `${LISTA}:1: tiene que ser \`{ "sinRecorrido": {…}, "sinTelefono": {…} }\`, cada pantalla con su razón`,
    );
    return null;
  }
  return lista;
}

/** Lo que se miró en el repo en `raiz` y sus problemas, una línea por cada uno. */
export function revisarRecorridos(raiz) {
  const problemas = [];
  const mirado = { pantallas: 0, recorridos: 0 };
  const listar = (dir) =>
    readdirSync(join(raiz, dir), { recursive: true })
      .map((n) => n.split("\\").join("/"))
      .sort();
  const leer = (ruta) => readFileSync(join(raiz, ruta), "utf8");
  let pantallas;
  let textoDeLista;
  const modulos = new Map();
  try {
    pantallas = listar(APP)
      .filter((n) => /(^|\/)page\.[jt]sx?$/.test(n))
      .map((n) => {
        const segmentos = segmentosDe(n);
        return { archivo: `${APP}/${n}`, segmentos, direccion: `/${segmentos.join("/")}` };
      });
    for (const nombre of listar(E2E).filter((n) => n.endsWith(".ts"))) {
      const ruta = `${E2E}/${nombre}`;
      modulos.set(ruta, leerModulo(ruta, leer(ruta)));
    }
    textoDeLista = leer(LISTA);
  } catch (error) {
    return { mirado, problemas: [`${error.path ?? E2E}:1: no se pudo leer: ${error.message}`] };
  }
  for (const modulo of modulos.values()) problemas.push(...modulo.problemas);
  const specs = [...modulos.values()].filter((m) => m.ruta.endsWith(".spec.ts"));
  mirado.pantallas = pantallas.length;
  mirado.recorridos = specs.length;
  if (pantallas.length === 0) problemas.push(`${APP}:1: no se encontró ninguna pantalla`);
  if (specs.length === 0) problemas.push(`${E2E}:1: no se encontró ningún recorrido`);
  const excepciones = leerExcepciones(textoDeLista, problemas);
  // Con un módulo que no se lee no se sabe qué abre: se dice eso y no una lista de faltas.
  if (excepciones === null || [...modulos.values()].some((m) => m.tapado === undefined)) {
    return { mirado, problemas };
  }

  const abiertas = { sinRecorrido: new Set(), sinTelefono: new Set() };
  for (const spec of specs) {
    visitasDe(spec, modulos, pantallas, (pantalla, telefono) => {
      abiertas.sinRecorrido.add(pantalla.direccion);
      if (telefono) abiertas.sinTelefono.add(pantalla.direccion);
    });
  }

  const direcciones = new Set(pantallas.map((p) => p.direccion));
  const lineaEnLista = (direccion) =>
    textoDeLista.slice(0, textoDeLista.indexOf(JSON.stringify(direccion))).split("\n").length;
  for (const clase of CLASES) {
    for (const direccion of Object.keys(excepciones[clase])) {
      const donde = `${LISTA}:${lineaEnLista(direccion)}`;
      if (!direcciones.has(direccion)) {
        problemas.push(`${donde}: \`${direccion}\` no es ninguna pantalla: quítala de ${clase}`);
      } else if (abiertas[clase].has(direccion)) {
        problemas.push(`${donde}: \`${direccion}\` ya tiene recorrido: quítala de ${clase}`);
      }
    }
  }
  for (const { archivo, direccion } of pantallas) {
    if (!abiertas.sinRecorrido.has(direccion)) {
      if (!(direccion in excepciones.sinRecorrido)) {
        problemas.push(`${archivo}:1: ningún recorrido abre \`${direccion}\``);
      }
    } else if (!abiertas.sinTelefono.has(direccion) && !(direccion in excepciones.sinTelefono)) {
      problemas.push(`${archivo}:1: ningún recorrido abre \`${direccion}\` en ancho de teléfono`);
    }
  }
  return { mirado, problemas };
}

if (llamadoDirecto(import.meta.url)) {
  const { mirado, problemas } = revisarRecorridos(process.cwd());
  if (problemas.length > 0) {
    console.error("Pantallas sin recorrido, o recorridos que no se pueden leer:");
    for (const problema of problemas) console.error(`  - ${problema}`);
    process.exit(1);
  }
  console.log(
    `Recorridos al día: ${mirado.pantallas} pantallas y ${mirado.recorridos} recorridos.`,
  );
}
