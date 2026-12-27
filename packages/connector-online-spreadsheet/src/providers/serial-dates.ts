/**
 * Fechas, horas y fechas con hora de una planilla: del número de serie al texto que lee la
 * inferencia de tipos (ADR 0128).
 *
 * Una planilla guarda una fecha como un número: los días desde el 30 de diciembre de 1899 (el
 * año 1900 cuenta como común, así que la época es esa y no hay corrección), y la parte decimal es
 * la hora como fracción del día. El número no trae zona: es lo que muestra el reloj de la
 * planilla. Por eso una fecha con hora sale como hora de reloj sin zona (`AAAA-MM-DDTHH:mm:ss`, la
 * misma forma con que llega a Mixto Lab un `timestamp` sin zona de otra fuente): no se inventa un
 * instante.
 *
 * Qué celda es una fecha no lo dice el número sino el formato de la celda (`DATE`, `TIME`,
 * `DATE_TIME`): lo da el adaptador, que aquí solo convierte.
 */

/** Los formatos de celda que dicen que su número es una fecha, una hora o las dos. */
export type DateKind = "DATE" | "TIME" | "DATE_TIME";

const DAY_MS = 86_400_000;
/** Las 00:00 del 30 de diciembre de 1899 (UTC), la época de los números de serie. */
const EPOCH_MS = Date.UTC(1899, 11, 30);
/** El primer y el último día que cabe en un tipo `date`: 0001-01-01 y 9999-12-31. */
const FIRST_DAY_MS = -62_135_596_800_000;
const LAST_DAY_MS = 253_402_214_400_000;

const pad = (n: number, size = 2) => String(n).padStart(size, "0");

/** `.123`, sin ceros al final, o nada si no hay fracción: así se escribe una sola forma. */
function fractionOf(ms: number): string {
  return ms === 0 ? "" : `.${pad(ms, 3).replace(/0+$/, "")}`;
}

/** `HH:mm:ss[.fracción]` de los milisegundos de un día (0 a 86.399.999). */
function clockOf(msOfDay: number): string {
  const hours = Math.floor(msOfDay / 3_600_000);
  const minutes = Math.floor((msOfDay % 3_600_000) / 60_000);
  const seconds = Math.floor((msOfDay % 60_000) / 1000);
  return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}${fractionOf(msOfDay % 1000)}`;
}

/**
 * El texto de una celda con formato de fecha, o `null` si su número no cabe como lo que dice el
 * formato y hay que dejarlo tal cual (nunca se pierde el valor):
 * - `DATE` con día entero es `AAAA-MM-DD`; con hora, sale con la hora (si no, se perdería).
 * - `DATE_TIME` es siempre fecha con hora, aunque sea medianoche.
 * - `TIME` de las 00:00 a las 24:00 (sin llegar) es `HH:mm:ss`. Una duración (`[h]:mm`, que puede
 *   pasar de un día o ser negativa) sale como horas transcurridas, `36:00:00`: texto, como antes.
 * - Un día fuera de los años 1 a 9999 no cabe en ninguna: `null`.
 *
 * La fracción se redondea al milisegundo (08:15:30 no es exacto en un número de punto flotante),
 * y lo que queda a menos de medio milisegundo de la medianoche pasa al día siguiente.
 */
export function textOfSerial(serial: number, kind: DateKind): string | null {
  if (!Number.isFinite(serial)) return null;
  const total = Math.round(serial * DAY_MS);
  if (!Number.isSafeInteger(total)) return null;
  const days = Math.floor(total / DAY_MS);
  const msOfDay = total - days * DAY_MS;

  if (kind === "TIME") {
    if (days === 0) return clockOf(msOfDay);
    const elapsed = Math.abs(total);
    const hours = Math.floor(elapsed / 3_600_000);
    const rest = clockOf(elapsed % 3_600_000).slice(3);
    return `${total < 0 ? "-" : ""}${pad(hours)}:${rest}`;
  }

  const dayMs = EPOCH_MS + days * DAY_MS;
  if (dayMs < FIRST_DAY_MS || dayMs > LAST_DAY_MS) return null;
  const day = new Date(dayMs);
  const date = `${pad(day.getUTCFullYear(), 4)}-${pad(day.getUTCMonth() + 1)}-${pad(day.getUTCDate())}`;
  if (kind === "DATE" && msOfDay === 0) return date;
  return `${date}T${clockOf(msOfDay)}`;
}

// ── El rectángulo de una lectura, en notación A1 ───────────────────────────────────────

/** Las letras de una columna (0 es `A`, 26 es `AA`). */
export function columnLetters(index: number): string {
  let letters = "";
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) {
    letters = String.fromCharCode(65 + ((n - 1) % 26)) + letters;
  }
  return letters;
}

function columnIndex(letters: string): number {
  let index = 0;
  for (const letter of letters.toUpperCase()) index = index * 26 + (letter.charCodeAt(0) - 64);
  return index - 1;
}

/** Dónde empieza una lectura: fila y columna, desde cero. */
export interface Corner {
  readonly row: number;
  readonly column: number;
}

/**
 * El rango que escribió la persona, en la única forma en que se sabe dónde empieza: las columnas y
 * las filas de menor a mayor (`D10:A1` es `A1:D10`, `20:3` es `3:20`, `D5:B` es `B5:D`), con las
 * letras en mayúscula y las filas sin ceros a la izquierda. Así la esquina no depende de que el
 * proveedor ordene o no un rango escrito al revés: los formatos se piden de las mismas celdas de
 * las que llegan los valores.
 *
 * `null` si no se puede ubicar: una fila cero, o un primer lado sin fila con un segundo con fila
 * (`A:D5`, que tanto puede ser `A1:D5` como `A5:D`). Ese rango se rechaza antes de pedir nada.
 */
export function canonicalRange(range: string): string | null {
  const rows = /^([0-9]+):([0-9]+)$/.exec(range);
  if (rows !== null) {
    const from = Number(rows[1]);
    const to = Number(rows[2]);
    if (from < 1 || to < 1) return null;
    return `${Math.min(from, to)}:${Math.max(from, to)}`;
  }
  const cells = /^([A-Za-z]+)([0-9]*)(?::([A-Za-z]+)([0-9]*))?$/.exec(range);
  if (cells === null) return null;
  const [, firstLetters = "", firstDigits = "", secondLetters, secondDigits = ""] = cells;
  if (
    (firstDigits !== "" && Number(firstDigits) < 1) ||
    (secondDigits !== "" && Number(secondDigits) < 1)
  ) {
    return null;
  }
  if (secondLetters === undefined) {
    return `${firstLetters.toUpperCase()}${firstDigits === "" ? "" : Number(firstDigits)}`;
  }
  // Sin fila en el primer lado y con fila en el segundo no se sabe dónde empieza.
  if (firstDigits === "" && secondDigits !== "") return null;
  const left = columnLetters(Math.min(columnIndex(firstLetters), columnIndex(secondLetters)));
  const right = columnLetters(Math.max(columnIndex(firstLetters), columnIndex(secondLetters)));
  if (firstDigits === "") return `${left}:${right}`;
  if (secondDigits === "") return `${left}${Number(firstDigits)}:${right}`;
  const top = Math.min(Number(firstDigits), Number(secondDigits));
  const bottom = Math.max(Number(firstDigits), Number(secondDigits));
  return `${left}${top}:${right}${bottom}`;
}

/**
 * La esquina de arriba a la izquierda de un rango ya ordenado por `canonicalRange` (`B2`,
 * `A1:D500`, `A:D`, `3:20`). Sin rango, o sin fila o sin columna en su primer lado, empieza en la
 * primera. Los valores de una lectura empiezan ahí, como lo dice la documentación: se entregan
 * desde la primera celda del rango.
 */
export function cornerOf(range: string | null): Corner {
  if (range === null) return { row: 0, column: 0 };
  const first = range.split(":")[0] ?? "";
  const match = /^([A-Za-z]*)([0-9]*)$/.exec(first);
  const letters = match?.[1] ?? "";
  const digits = match?.[2] ?? "";
  return {
    row: digits === "" ? 0 : Math.max(0, Number(digits) - 1),
    column: letters === "" ? 0 : columnIndex(letters),
  };
}

/**
 * El rectángulo que ocupan las filas leídas, en notación A1 con la hoja entre comillas: de la
 * esquina del rango, `rows` filas y `width` columnas. Es lo único que hay que pedir para saber el
 * formato de las celdas que llegaron.
 */
export function rectangleOf(
  sheetName: string,
  corner: Corner,
  rows: number,
  width: number,
): string {
  const name = `'${sheetName.replaceAll("'", "''")}'`;
  const from = `${columnLetters(corner.column)}${corner.row + 1}`;
  const to = `${columnLetters(corner.column + width - 1)}${corner.row + rows}`;
  return `${name}!${from}:${to}`;
}
