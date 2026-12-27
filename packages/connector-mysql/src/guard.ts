/**
 * Qué texto puede llegar a ejecutarse. Es una de las capas de la solo lectura (ADR 0233): las otras
 * son preparar la sentencia (una que no entrega columnas no se ejecuta) y la transacción de solo
 * lectura del servidor.
 */

/** Las palabras con que empieza una lectura. Un paréntesis abre una lectura entre paréntesis. */
const READ_STARTS = new Set([
  "select",
  "with",
  "show",
  "describe",
  "desc",
  "explain",
  "values",
  "table",
]);

/** Un espacio en blanco, o un carácter de control, como los separa el servidor. */
const isBlank = (char: string): boolean => char !== "" && (char <= " " || /\s/.test(char));

/**
 * La primera palabra de la consulta, en minúsculas, saltando espacios y comentarios. `"("` si
 * empieza con un paréntesis. `undefined` si no se puede decir: empieza con un comentario que el
 * servidor ejecuta (`/*!` o `/*M!`), un comentario sin cerrar o algo que no es una palabra.
 */
export function firstWordOf(sql: string): string | undefined {
  let at = 0;
  while (at < sql.length) {
    const char = sql.charAt(at);
    if (isBlank(char)) {
      at += 1;
    } else if (char === "#" || (sql.startsWith("--", at) && isDashComment(sql, at))) {
      const end = sql.indexOf("\n", at);
      at = end < 0 ? sql.length : end + 1;
    } else if (sql.startsWith("/*", at)) {
      if (sql.startsWith("/*!", at) || /^\/\*M!/i.test(sql.slice(at, at + 4))) return undefined;
      const end = sql.indexOf("*/", at + 2);
      if (end < 0) return undefined;
      at = end + 2;
    } else if (char === "(") {
      return "(";
    } else {
      return /^[A-Za-z_]+/.exec(sql.slice(at, at + 32))?.[0]?.toLowerCase();
    }
  }
  return undefined;
}

/** MySQL lee `--` como comentario solo si lo sigue un blanco o el final del texto. */
function isDashComment(sql: string, at: number): boolean {
  const next = sql.charAt(at + 2);
  return next === "" || isBlank(next);
}

/** ¿Empieza como una lectura? Lo que no (un `analyze`, un `set statement … for`) no se ejecuta. */
export function startsAsRead(sql: string): boolean {
  const word = firstWordOf(sql);
  return word !== undefined && (word === "(" || READ_STARTS.has(word));
}

/**
 * `SET_VAR` en una indicación del optimizador (`/*+ … *\/`) cambia un ajuste de la sesión solo
 * mientras corre esa consulta, y lo repone al terminar. Con la zona horaria, el servidor escribiría
 * los instantes en otra zona y no quedaría rastro para notarlo, así que la consulta se rechaza.
 */
export function changesSettingsByHint(sql: string): boolean {
  // Un solo recorrido: el texto lo escribe una persona y no puede costar más que su largo.
  const text = sql.toUpperCase();
  let at = text.indexOf("/*+");
  while (at >= 0) {
    const end = text.indexOf("*/", at + 3);
    if (text.slice(at + 3, end < 0 ? text.length : end).includes("SET_VAR")) return true;
    // Sin cierre, lo que sigue ya se miró entero.
    if (end < 0) return false;
    at = text.indexOf("/*+", end + 2);
  }
  return false;
}

/**
 * `LOAD_FILE` entrega el contenido de un archivo del servidor a una cuenta con el privilegio
 * `FILE`, y para el servidor eso es leer: ni la transacción de solo lectura ni el preparado lo
 * frenan. Se rechaza todo texto que lo nombre, también dentro de un texto o un comentario: los
 * comentarios no parten el nombre de una función, así que no hay otra forma de escribirlo.
 */
export function readsServerFiles(sql: string): boolean {
  return /load_file/i.test(sql);
}
