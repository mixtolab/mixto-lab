// El mapa de funcionalidades de la habilidad `verificar-mixto` cubre las pantallas de la app y no
// se pudre en silencio (ADR 0148).
//
// Uso: node scripts/check-feature-map.mjs
// Una pantalla es un `page.tsx` de `apps/web/src/app`. El mapa es un archivo `.md` por
// funcionalidad en `.claude/skills/verificar-mixto/funciones/`, con un título y cuatro secciones
// fijas, en orden y con algo escrito; `README.md` es su índice. Un archivo cubre las pantallas que
// nombra como `pantalla:/ruta`, entre comillas invertidas, en "Cómo se llega". Da rojo si una
// pantalla no está en ninguno, si el mapa nombra una que no existe, si a un archivo le falta una
// sección, si el índice y los archivos no calzan, o si la habilidad cita una clave de idioma
// (`@a.b`) que no es un texto de `es` y de `en`. Las excepciones, con su razón, van en
// `sin-mapa.json`. También da rojo si no puede mirar: no hay pantallas o funcionalidades, un
// archivo no se lee, un bloque de código no se cierra o un JSON no se entiende.
//
// No mira si las recetas funcionan: eso solo se sabe manejando la app.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { llamadoDirecto } from "../deploy/llamado-directo.mjs";

const APP = "apps/web/src/app";
const HABILIDAD = ".claude/skills/verificar-mixto";
const FUNCIONES = `${HABILIDAD}/funciones`;
const LISTA = `${HABILIDAD}/sin-mapa.json`;
const IDIOMAS = ["es", "en"].map((idioma) => `apps/web/messages/${idioma}.json`);
export const SECCIONES = ["Qué incluye", "Cómo se llega", "Cómo se maneja", "Trampas"];
const CON_PANTALLAS = "Cómo se llega";
const PANTALLA = /`pantalla:([^`]*)`/g;
// Una clave de idioma: `@` con al menos un punto, sin nada pegado antes (un correo no lo es).
const CLAVE = /(?<![\w.@/-])@([A-Za-z][\w-]*(?:\.[\w-]+)+)/g;

const lineaDe = (texto, indice) => texto.slice(0, indice).split("\n").length;

/** El título y las secciones `##` de un archivo, sin mirar dentro de los bloques de código. */
export function leerFuncion(texto) {
  const secciones = [];
  let titulo = false;
  let cerca = null;
  texto.split("\n").forEach((linea, i) => {
    const marca = /^\s*(`{3,}|~{3,})/.exec(linea)?.[1];
    if (marca !== undefined) {
      if (cerca === null) cerca = marca;
      else if (marca.startsWith(cerca)) cerca = null;
    } else if (cerca === null) {
      if (/^# \S/.test(linea)) titulo = true;
      const nombre = /^## (.*?)\s*$/.exec(linea)?.[1];
      if (nombre !== undefined) {
        secciones.push({ nombre, linea: i + 1, cuerpo: [] });
        return;
      }
    }
    secciones.at(-1)?.cuerpo.push(linea);
  });
  return { titulo, secciones, sinCerrar: cerca !== null };
}

function pantallaDe(archivo) {
  const segmentos = archivo
    .split("/")
    .slice(0, -1)
    .filter((s) => !/^\(.*\)$/.test(s));
  return `/${segmentos.join("/")}`;
}

function esTexto(mensajes, clave) {
  let nodo = mensajes;
  for (const parte of clave.split(".")) {
    nodo = typeof nodo === "object" && nodo !== null && Object.hasOwn(nodo, parte) && nodo[parte];
  }
  return typeof nodo === "string";
}

/** Lo que se miró en el repo en `raiz` y sus problemas, una línea por cada uno. */
export function revisarMapa(raiz) {
  const problemas = [];
  const mirado = { pantallas: 0, funciones: 0, claves: 0 };
  const listar = (dir, opciones) => readdirSync(join(raiz, dir), opciones).map(String).sort();
  const leer = (ruta) => readFileSync(join(raiz, ruta), "utf8");
  let pantallas;
  let archivos;
  const textos = new Map();
  try {
    pantallas = listar(APP, { recursive: true })
      .map((n) => n.split("\\").join("/"))
      .filter((n) => /(^|\/)page\.[jt]sx?$/.test(n))
      .map((n) => ({ archivo: `${APP}/${n}`, direccion: pantallaDe(n) }));
    archivos = listar(FUNCIONES).filter((n) => n.endsWith(".md"));
    for (const ruta of [`${HABILIDAD}/SKILL.md`, LISTA, ...IDIOMAS]) textos.set(ruta, leer(ruta));
    for (const n of archivos) textos.set(`${FUNCIONES}/${n}`, leer(`${FUNCIONES}/${n}`));
  } catch (error) {
    return {
      mirado,
      problemas: [`${error.path ?? HABILIDAD}:1: no se pudo leer: ${error.message}`],
    };
  }
  const funciones = archivos.filter((n) => n !== "README.md");
  mirado.pantallas = pantallas.length;
  mirado.funciones = funciones.length;
  if (pantallas.length === 0) problemas.push(`${APP}:1: no se encontró ninguna pantalla`);
  if (funciones.length === 0)
    problemas.push(`${FUNCIONES}:1: no se encontró ninguna funcionalidad`);

  const json = (ruta) => {
    try {
      return JSON.parse(textos.get(ruta));
    } catch (error) {
      problemas.push(`${ruta}:1: no es JSON: ${error.message}`);
      return null;
    }
  };
  const esObjeto = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
  let excepciones = json(LISTA);
  if (
    excepciones !== null &&
    !(
      esObjeto(excepciones) &&
      Object.keys(excepciones).join() === "sinFuncion" &&
      esObjeto(excepciones.sinFuncion) &&
      Object.values(excepciones.sinFuncion).every((r) => typeof r === "string" && r.trim() !== "")
    )
  ) {
    problemas.push(
      `${LISTA}:1: tiene que ser \`{ "sinFuncion": {…} }\`, cada pantalla con su razón`,
    );
    excepciones = null;
  }

  // El índice y los archivos dicen lo mismo.
  const indice = textos.get(`${FUNCIONES}/README.md`);
  if (indice === undefined) problemas.push(`${FUNCIONES}/README.md:1: falta el índice del mapa`);
  else {
    const enlaces = [...indice.matchAll(/\]\((?:\.\/)?([\w-]+\.md)(?:#[^)]*)?\)/g)];
    for (const m of enlaces) {
      if (!funciones.includes(m[1])) {
        problemas.push(
          `${FUNCIONES}/README.md:${lineaDe(indice, m.index)}: enlaza \`${m[1]}\`, que no existe`,
        );
      }
    }
    for (const nombre of funciones) {
      if (!enlaces.some((m) => m[1] === nombre)) {
        problemas.push(`${FUNCIONES}/${nombre}:1: no está en el índice (\`README.md\`)`);
      }
    }
  }

  const existen = new Set(pantallas.map((p) => p.direccion));
  const cubiertas = new Set();
  for (const nombre of funciones) {
    const ruta = `${FUNCIONES}/${nombre}`;
    const texto = textos.get(ruta);
    const { titulo, secciones, sinCerrar } = leerFuncion(texto);
    if (sinCerrar) problemas.push(`${ruta}:1: tiene un bloque de código sin cerrar`);
    if (!titulo) problemas.push(`${ruta}:1: le falta el título (\`# …\`)`);
    if (secciones.map((s) => s.nombre).join("\n") !== SECCIONES.join("\n")) {
      problemas.push(
        `${ruta}:1: sus secciones tienen que ser, en orden: ${SECCIONES.join(", ")} (tiene: ${
          secciones.map((s) => s.nombre).join(", ") || "ninguna"
        })`,
      );
    }
    for (const s of secciones) {
      if (s.cuerpo.join("").trim() === "") {
        problemas.push(`${ruta}:${s.linea}: la sección "${s.nombre}" está vacía`);
      }
    }
    const llegada = secciones.filter((s) => s.nombre === CON_PANTALLAS);
    for (const s of llegada) {
      for (const m of s.cuerpo.join("\n").matchAll(PANTALLA)) cubiertas.add(m[1]);
    }
    for (const m of texto.matchAll(PANTALLA)) {
      if (!existen.has(m[1])) {
        problemas.push(
          `${ruta}:${lineaDe(texto, m.index)}: \`pantalla:${m[1]}\` no es ninguna pantalla de la app`,
        );
      }
    }
  }

  const idiomas = IDIOMAS.map((ruta) => [ruta, json(ruta)]);
  for (const [ruta, texto] of textos) {
    if (!ruta.endsWith(".md")) continue;
    for (const m of texto.matchAll(CLAVE)) {
      mirado.claves += 1;
      for (const [idioma, mensajes] of idiomas) {
        if (mensajes !== null && !esTexto(mensajes, m[1])) {
          problemas.push(
            `${ruta}:${lineaDe(texto, m.index)}: \`@${m[1]}\` no es un texto de ${idioma}`,
          );
        }
      }
    }
  }

  if (excepciones === null) return { mirado, problemas };
  const lista = textos.get(LISTA);
  for (const direccion of Object.keys(excepciones.sinFuncion)) {
    const donde = `${LISTA}:${lineaDe(lista, lista.indexOf(JSON.stringify(direccion)))}`;
    if (!existen.has(direccion)) {
      problemas.push(`${donde}: \`${direccion}\` no es ninguna pantalla: quítala`);
    } else if (cubiertas.has(direccion)) {
      problemas.push(`${donde}: \`${direccion}\` ya está en el mapa: quítala`);
    }
  }
  for (const { archivo, direccion } of pantallas) {
    if (!cubiertas.has(direccion) && !Object.hasOwn(excepciones.sinFuncion, direccion)) {
      problemas.push(
        `${archivo}:1: \`${direccion}\` no está en ninguna funcionalidad del mapa: nómbrala como \`pantalla:${direccion}\` en "${CON_PANTALLAS}" de un archivo de ${FUNCIONES}/`,
      );
    }
  }
  return { mirado, problemas };
}

if (llamadoDirecto(import.meta.url)) {
  const { mirado, problemas } = revisarMapa(fileURLToPath(new URL("..", import.meta.url)));
  for (const p of problemas) console.error(p);
  if (problemas.length > 0) process.exit(1);
  console.log(
    `Mapa al día: ${mirado.pantallas} pantallas, ${mirado.funciones} funcionalidades y ${mirado.claves} claves citadas.`,
  );
}
