// Qué no se escribe en el archivo de un paquete que no terminó (ADR 0129).
//
// El archivo guarda consultas de la base, líneas de comando y el final de una salida: los tres
// pueden traer valores (un dato de un usuario, una clave, una URL con contraseña). Aquí está todo
// lo que los limpia, sin importar nada para que el hijo que habla con la base lo cargue solo.
// Falla cerrando: lo que no se puede limpiar con seguridad no se escribe.

/** Con qué empieza la línea de JSON que deja el hijo que mira la base. */
export const PREFIJO_DE_LA_BASE = "RASTRO-BASE ";

/** Cuánto de una consulta o de una línea se guarda, ya limpia. */
export const TOPE_DE_CONSULTA = 300;
export const TOPE_DE_LINEA = 400;

const ES_IDENTIFICADOR = /[A-Za-z0-9_$]/;
const ES_ETIQUETA = /[A-Za-z0-9_\u0080-￿]/;

/** Hasta dónde llega un comentario de bloque (anidados, como en Postgres), o el final del texto. */
function finDeBloque(texto, desde) {
  let profundidad = 1;
  let i = desde;
  while (i < texto.length && profundidad > 0) {
    if (texto.startsWith("/*", i)) {
      profundidad += 1;
      i += 2;
    } else if (texto.startsWith("*/", i)) {
      profundidad -= 1;
      i += 2;
    } else {
      i += 1;
    }
  }
  return i;
}

/** Hasta dónde llega una cadena con comillas simples (con `''` y, si es de tipo E, con `\`). */
function finDeCadena(texto, desde, conBarra) {
  let i = desde;
  while (i < texto.length) {
    if (conBarra && texto[i] === "\\") i += 2;
    else if (texto[i] === "'") {
      if (texto[i + 1] === "'") i += 2;
      else return i + 1;
    } else i += 1;
  }
  return texto.length;
}

/** La etiqueta de una cadena con dólares que empieza en `desde` (`$$`, `$tag$`), o null. */
function etiquetaDeDolares(texto, desde) {
  let i = desde + 1;
  if (ES_ETIQUETA.test(texto[i] ?? "") && /[0-9]/.test(texto[i])) return null; // `$1` es un parámetro
  while (i < texto.length && ES_ETIQUETA.test(texto[i])) i += 1;
  return texto[i] === "$" ? texto.slice(desde, i + 1) : null;
}

/**
 * Deja la forma de una consulta y quita sus valores: cadenas (`'…'`, `E'…'`, `$$…$$`), números y
 * comentarios pasan a `?`. Lo que está sin cerrar (la base corta la consulta a 1024 caracteres) se
 * descarta hasta el final. Si aun así queda una comilla suelta, no se devuelve la consulta.
 */
export function limpiarConsulta(texto) {
  const entrada = String(texto ?? "");
  let salida = "";
  let i = 0;
  while (i < entrada.length) {
    const c = entrada[i];
    const anterior = entrada[i - 1] ?? "";
    if (entrada.startsWith("--", i)) {
      const fin = entrada.indexOf("\n", i);
      i = fin === -1 ? entrada.length : fin;
      salida += " ";
    } else if (entrada.startsWith("/*", i)) {
      i = finDeBloque(entrada, i + 2);
      salida += " ";
    } else if (c === "'") {
      // Una E pegada antes (`E'a\'b'`) hace que la barra escape; lo demás, no.
      const conPrefijo =
        /[eEbBxXnN]/.test(anterior) && !ES_IDENTIFICADOR.test(entrada[i - 2] ?? "");
      const conBarra = conPrefijo && /[eE]/.test(anterior);
      i = finDeCadena(entrada, i + 1, conBarra);
      // El prefijo (`E'…'`, `B'…'`) es parte del valor: se va con él.
      salida = `${conPrefijo ? salida.slice(0, -1) : salida}?`;
    } else if (c === '"') {
      // Un identificador entre comillas: se conserva, pero se recorre entero para no confundir
      // una comilla simple de dentro con una cadena.
      let fin = i + 1;
      while (fin < entrada.length && entrada[fin] !== '"') fin += 1;
      salida += entrada.slice(i, fin + 1);
      i = fin + 1;
    } else if (c === "$" && !ES_IDENTIFICADOR.test(anterior)) {
      const etiqueta = etiquetaDeDolares(entrada, i);
      if (etiqueta === null) {
        salida += c;
        i += 1;
      } else {
        const fin = entrada.indexOf(etiqueta, i + etiqueta.length);
        i = fin === -1 ? entrada.length : fin + etiqueta.length;
        salida += "?";
      }
    } else if (/[0-9]/.test(c) && !ES_IDENTIFICADOR.test(anterior)) {
      const numero = /^(0[xX][0-9a-fA-F_]+|[0-9][0-9_]*(\.[0-9_]*)?([eE][+-]?[0-9]+)?)/.exec(
        entrada.slice(i),
      );
      i += numero?.[0].length ?? 1;
      salida += "?";
    } else {
      salida += c;
      i += 1;
    }
  }
  const limpia = salida.replace(/\s+/g, " ").trim();
  if (limpia.includes("'") || /\$[A-Za-z_]*\$/.test(limpia))
    return "(consulta que no se pudo limpiar)";
  return limpia.length > TOPE_DE_CONSULTA ? `${limpia.slice(0, TOPE_DE_CONSULTA)}…` : limpia;
}

/** Nombres que suenan a secreto: sus valores no se escriben. */
const NOMBRE_SECRETO =
  /pass|secret|token|key|clave|credential|auth|cookie|private|signature|session|dsn|url|uri/i;
/** Un valor: entre comillas dobles, entre comillas simples o hasta el próximo espacio. */
const VALOR = `("[^"]*"|'[^']*'|\\S+)`;
/**
 * Un nombre que suena a secreto seguido de `=` o `:`. El nombre puede venir entre comillas, también
 * escapadas: así lo escribe un JSON (`"password":"…"`) y un JSON dentro de otro (`\"password\":\"…\"`).
 */
const NOMBRE_CON_VALOR = new RegExp(
  `((?:--?)?(?:\\\\*["'])?[\\w.-]*(?:${NOMBRE_SECRETO.source})[\\w.-]*(?:\\\\*["'])?)(\\s*[=:]\\s*)`,
  "gi",
);

/**
 * Hasta dónde llega el valor que empieza en `desde`, después de un nombre de secreto y su separador.
 * Falla cerrando: lo que no se sabe dónde termina se tacha hasta el final de la línea.
 *
 * - Entre comillas (también escapadas): hasta la comilla que cierra; sin cierre, hasta el final.
 * - Después de `: ` (una cabecera, `Nombre: valor`): hasta el final. Ahí el valor trae espacios
 *   (`Authorization: Token abc`, `Cookie: a=b; sid=abc`, una frase), y tachar una sola palabra deja
 *   el resto a la vista.
 * - Lo demás (`NOMBRE=valor`, `archivo.ts:12:3`): hasta el próximo espacio.
 */
function finDelValor(linea, desde, separador) {
  const abre = /^(\\*)(["'])/.exec(linea.slice(desde));
  if (abre !== null) {
    if (abre[1] !== "") {
      // Comillas escapadas: cierra la misma secuencia (`\"…\"`).
      const cierre = linea.indexOf(abre[0], desde + abre[0].length);
      return cierre === -1 ? linea.length : cierre + abre[0].length;
    }
    let i = desde + 1;
    while (i < linea.length) {
      if (linea[i] === "\\") i += 2;
      else if (linea[i] === abre[2]) return i + 1;
      else i += 1;
    }
    return linea.length;
  }
  if (/:\s+$/.test(separador)) return linea.length;
  let i = desde;
  while (i < linea.length && !/\s/.test(linea[i])) i += 1;
  return i;
}

/** Tacha el valor que sigue a cada nombre de secreto de la línea. */
function taparValoresConNombre(linea) {
  let salida = "";
  let desde = 0;
  NOMBRE_CON_VALOR.lastIndex = 0;
  for (;;) {
    const hallado = NOMBRE_CON_VALOR.exec(linea);
    if (hallado === null) break;
    const inicio = hallado.index + hallado[0].length;
    const fin = finDelValor(linea, inicio, hallado[2]);
    salida += `${linea.slice(desde, inicio)}***`;
    desde = fin;
    NOMBRE_CON_VALOR.lastIndex = fin;
  }
  return salida + linea.slice(desde);
}

/** Tacha, donde aparezcan tal cual, los valores secretos que se conocen. */
export function tacharValores(texto, secretos = []) {
  let limpio = String(texto ?? "");
  for (const secreto of secretos) limpio = limpio.split(secreto).join("***");
  return limpio;
}

/** Deja un texto en una sola línea: los saltos y los caracteres de control pasan a un espacio. */
export function enUnaLinea(texto) {
  return String(texto ?? "").replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, " ");
}

/**
 * Cuánto de una línea se mira para limpiarla. Las reglas de abajo cuestan el cuadrado del largo en
 * una línea sin espacios (puntos de avance, un volcado en hexadecimal): con 99 000 caracteres son
 * entre 5 y 17 s con el proceso de la compuerta detenido, sin plazo que lo corte.
 */
export const TOPE_ANTES_DE_LIMPIAR = 4000;

/**
 * Corta una línea demasiado larga antes de limpiarla. La última palabra queda a medias y no se
 * puede limpiar con seguridad (la clave de una URL sin su `@`): se descarta entera.
 */
function cortarAntesDeLimpiar(linea) {
  if (linea.length <= TOPE_ANTES_DE_LIMPIAR) return linea;
  let fin = TOPE_ANTES_DE_LIMPIAR;
  while (fin > 0 && !/\s/.test(linea[fin - 1])) fin -= 1;
  return `${linea.slice(0, fin)}…`;
}

/**
 * Los valores de las variables de entorno cuyo nombre suena a secreto o a conexión, para tacharlos
 * donde aparezcan tal cual (una prueba que imprime su clave, una línea de comando que la repite).
 * Los muy cortos no se tachan: serían una letra suelta y taparían medio texto. La contraseña suelta de
 * una URL tampoco (la del control es `postgres`, y taparía hasta el nombre de un conector): la de una
 * URL se tacha por su forma, en `limpiarLinea`.
 */
export function valoresSecretos(env) {
  const valores = new Set();
  for (const [nombre, valor] of Object.entries(env ?? {})) {
    if (typeof valor !== "string" || valor.length < 6 || !NOMBRE_SECRETO.test(nombre)) continue;
    valores.add(valor);
  }
  // Los más largos primero: tachar una clave no deja a medias a la URL que la contiene.
  return [...valores].sort((a, b) => b.length - a.length);
}

/**
 * Quita de una línea (de una línea de comando o de una salida) lo que parece un secreto: la
 * contraseña de una URL, el valor que sigue a un nombre que suena a secreto (`NOMBRE=valor`,
 * `"nombre":"valor"`, `Nombre: valor hasta el final`, `--nombre valor`), un `Bearer`, y los valores
 * secretos que se conocen. Nunca la deja pasar de `TOPE_DE_LINEA`.
 */
export function limpiarLinea(texto, secretos = []) {
  // Los valores conocidos se tachan sobre la línea entera (cuesta lo que mide), antes de cortarla.
  let linea = cortarAntesDeLimpiar(tacharValores(texto, secretos));
  linea = linea
    .replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/@]*@/gi, "$1***@")
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, "$1 ***");
  linea = taparValoresConNombre(linea).replace(
    new RegExp(`(--[\\w.-]*(?:${NOMBRE_SECRETO.source})[\\w.-]*)(\\s+)(?!-)${VALOR}`, "gi"),
    "$1$2***",
  );
  return linea.length > TOPE_DE_LINEA ? `${linea.slice(0, TOPE_DE_LINEA)}…` : linea;
}

/** Limpia un texto de varias líneas (el final de una salida), línea por línea. */
export function limpiarTexto(texto, secretos = []) {
  return String(texto ?? "")
    .split("\n")
    .map((linea) => limpiarLinea(linea.replace(/\r/g, ""), secretos))
    .join("\n");
}
