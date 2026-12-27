/**
 * La hora de reloj de una zona horaria: qué dice el reloj en un instante, cuánto se adelanta a UTC,
 * en qué instantes marca una hora y en qué instante empieza un día (ADR 0169 y 0187). Es solo
 * aritmética: no escribe texto para personas (eso es `format.ts`). Es el único lector de zonas del
 * producto (`scripts/check-zone-reader.mjs` falla con otro); lo usan el servidor y el navegador, así
 * que no importa nada de `node:`. La zona llega siempre de quien llama.
 *
 * La **hora de reloj** se da en milisegundos, contada como si fuera UTC: el 1970-01-02 a las 00:00
 * de cualquier zona es 86.400.000. Un **día** es su número de días desde el 1970-01-01.
 *
 * Para los instantes de una hora y el comienzo de un día supone que una zona no cambia de adelanto
 * dos veces entre dos días seguidos. Si lo hiciera, uno de esos podría salir corrido.
 */
import { AppError } from "./errors";

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** La medianoche UTC de una fecha. `Date.UTC` leería un año menor a 100 como del siglo veinte. */
function utcMidnight(year: number, month: number, day: number): number {
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  return date.getTime();
}

/** El primer y el último día que se pueden escribir: 0001-01-01 y 9999-12-31. */
const FIRST_DAY = utcMidnight(1, 1, 1) / DAY;
const LAST_DAY = utcMidnight(9999, 12, 31) / DAY;

/**
 * Lo que puede caer en esos días en alguna zona: ninguna se adelanta ni se atrasa un día entero.
 * Fuera de aquí ni se pregunta, y todo lo que se mira alrededor (dos o tres días) es un instante
 * que `Date` puede contar.
 */
const FIRST_INSTANT = (FIRST_DAY - 1) * DAY;
const LAST_INSTANT = (LAST_DAY + 2) * DAY;

function outOfRange(): AppError {
  return new AppError("validation_failed", "The date falls outside the years 0001 to 9999", {
    details: { reason: "date_out_of_range" },
  });
}

function invalidZone(): AppError {
  return new AppError("internal", "The time zone is not a valid IANA time zone", {
    details: { reason: "invalid_timezone" },
  });
}

const pad = (value: number, length = 2): string => String(value).padStart(length, "0");

/** La fecha `AAAA-MM-DD` de un número de día. */
function dayText(day: number): string {
  const date = new Date(day * DAY);
  return `${pad(date.getUTCFullYear(), 4)}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}

export interface ZoneReading {
  /** La hora de reloj de la zona. */
  readonly wall: number;
  /** Cuánto se adelanta la zona a UTC, en milisegundos: negativo al oeste. */
  readonly offset: number;
}

/** Un instante leído entero en la zona: lo que necesita quien empareja puntos de una serie. */
export interface ZonePoint extends ZoneReading {
  /** La fecha de calendario, `AAAA-MM-DD`. */
  readonly date: string;
  /** La hora del reloj, `HH:MM:SS`, sin los milisegundos. */
  readonly time: string;
  /** 0 la primera vez que el reloj marca esa hora; 1 la segunda (el reloj se atrasó). */
  readonly turn: 0 | 1;
  /** Es el primer instante de su día: el de `startOfDay`. */
  readonly dayStart: boolean;
}

export interface ZoneClock {
  /** Lo que dice el reloj en un instante (milisegundos desde 1970). */
  at(instant: number): ZoneReading;
  /**
   * Lo mismo, con la fecha y la hora escritas, la vuelta y si empieza el día. Mira el reloj un día
   * antes y un milisegundo antes del instante, también fuera de los años 0001 a 9999: los bordes
   * del calendario se leen. Con la forma para series, esas miradas caen casi siempre en horas que
   * la serie ya preguntó.
   */
  point(instant: number): ZonePoint;
  /** La fecha de calendario (`AAAA-MM-DD`) que es en la zona en un instante. */
  dateAt(instant: number): string;
  /**
   * Los instantes en que el reloj marca una hora de reloj, de menor a mayor: uno casi siempre, dos
   * si esa hora se repite (el reloj se atrasó). Si no existe (el reloj saltó por encima), el primer
   * instante en que el reloj ya la pasó: con un salto de las 02:00 a las 03:00, las 02:30 dan el
   * instante de las 03:00. Nunca vuelve vacío.
   */
  instantsAt(wall: number): number[];
  /**
   * El primer instante de un día. Si la medianoche se repite, la primera; si no existe (el reloj
   * salta por encima), el primer instante que ya la pasó. Un día que la zona se saltó entero
   * empieza donde el siguiente.
   */
  startOfDay(day: number): number;
}

export interface ZoneClockOptions {
  /**
   * Para leer muchos instantes cercanos, como los de una serie (ADR 0187). El adelanto se pregunta
   * a `Intl` en los dos bordes de cada hora UTC y, si es el mismo, vale para toda la hora: los
   * instantes de una misma hora, y los que se miran alrededor de cada uno, no vuelven a preguntar.
   * Supone que ninguna zona cambia de adelanto dos veces en una misma hora (ADR 0162).
   *
   * Recuerda cada borde que preguntó mientras el lector vive, sin olvidar ninguno: lo que ocupa
   * crece con lo leído (cada lectura suma a lo más unas decenas de bordes, y en una serie casi todos
   * se comparten), como la serie misma, que ya está en memoria. Por eso se arma uno por serie y se
   * suelta con ella. Un tope fijo que olvida lo más viejo hacía que una serie revuelta de más horas
   * que el tope volviera a preguntar casi todo: treinta veces más lento (revisión, ADR
   * 0187). Sin esta opción cada lectura es una pregunta, que es lo barato para pocos instantes
   * sueltos.
   */
  readonly series?: boolean;
}

/**
 * La zona del equipo que corre esto: la del servidor, o la del navegador. Sirve para proponer una
 * zona o para las pantallas que no son de un espacio; la hora de un espacio se lee con su zona.
 */
export function deviceTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/**
 * Si la zona viene por su nombre: empieza con una letra. `Intl` también lee un desfase (`+05:30`,
 * `-03`, con cualquiera de los dos signos menos), pero hay motores (Postgres) que le entienden el
 * signo al revés, y un desfase no sabe de cambios de hora.
 */
export function isZoneName(timeZone: string): boolean {
  return /^[A-Za-z]/.test(timeZone);
}

/** Si el equipo conoce la zona (un nombre IANA, un alias como `UTC` o un desfase). */
export function isKnownTimeZone(timeZone: string): boolean {
  try {
    zoneClock(timeZone);
    return true;
  } catch {
    return false;
  }
}

/**
 * El lector de una zona. Armarlo es lo caro: se arma una vez y se pregunta muchas. Una zona que el
 * equipo no conoce es un `AppError` con la razón `invalid_timezone`; un instante, una hora o un día
 * fuera de los años 0001 a 9999 en esa zona, uno con la razón `date_out_of_range`.
 */
export function zoneClock(timeZone: string, options: ZoneClockOptions = {}): ZoneClock {
  let format: Intl.DateTimeFormat;
  try {
    // El idioma solo decide cómo se escriben las partes; se leen por su tipo, no por su orden.
    format = new Intl.DateTimeFormat("en-US-u-ca-gregory-nu-latn", {
      timeZone,
      hourCycle: "h23",
      era: "short",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    });
  } catch {
    throw invalidZone();
  }

  /** La hora de reloj preguntada a `Intl`, también la de un instante fuera de los años que se dan. */
  const ask = (instant: number): number => {
    const parts: Partial<Record<Intl.DateTimeFormatPartTypes, string>> = {};
    for (const part of format.formatToParts(instant)) parts[part.type] = part.value;
    const year = Number(parts.year);
    return (
      utcMidnight(parts.era === "BC" ? 1 - year : year, Number(parts.month), Number(parts.day)) +
      Number(parts.hour) * HOUR +
      Number(parts.minute) * MINUTE +
      Number(parts.second) * SECOND +
      (((instant % SECOND) + SECOND) % SECOND)
    );
  };

  const wallOf = options.series === true ? byHour(ask) : ask;

  const checkInstant = (instant: number): void => {
    if (!Number.isInteger(instant) || instant < FIRST_INSTANT || instant >= LAST_INSTANT) {
      throw outOfRange();
    }
  };

  const checkDay = (day: number): void => {
    if (!Number.isInteger(day) || day < FIRST_DAY || day > LAST_DAY) throw outOfRange();
  };

  const at = (instant: number): ZoneReading => {
    checkInstant(instant);
    const wall = wallOf(instant);
    checkDay(Math.floor(wall / DAY));
    return { wall, offset: wall - instant };
  };

  /** Los instantes de una hora de reloj de un día que se puede escribir. */
  const instantsOf = (wall: number): number[] => {
    // La hora con cada uno de los adelantos que rigen cerca de ella.
    const candidates = new Set<number>();
    for (const shift of [-2, -1, 0, 1, 2]) {
      const near = wall + shift * DAY;
      candidates.add(wall - (wallOf(near) - near));
    }
    const exact = [...candidates].filter((instant) => wallOf(instant) === wall);
    if (exact.length > 0) return exact.sort((a, b) => a - b);
    // Esa hora no existe. Se busca por mitades el primer instante que ya la pasó; son menos de 30
    // pasos.
    let before = wall - 3 * DAY;
    let after = wall + 3 * DAY;
    while (after - before > 1) {
      const middle = Math.floor((before + after) / 2);
      if (wallOf(middle) < wall) before = middle;
      else after = middle;
    }
    return [after];
  };

  return {
    at,
    point(instant) {
      const { wall, offset } = at(instant);
      // Si un día antes el reloj iba más adelantado, se atrasó entre medio: es la segunda vuelta
      // si ese mismo atraso antes ya marcaba esta hora.
      const dayBefore = instant - DAY;
      const setBack = wallOf(dayBefore) - dayBefore - offset;
      const turn: 0 | 1 = setBack > 0 && wallOf(instant - setBack) === wall ? 1 : 0;
      const day = Math.floor(wall / DAY);
      const dayStart = turn === 0 && Math.floor(wallOf(instant - 1) / DAY) < day;
      const clock = new Date(wall);
      const time = `${pad(clock.getUTCHours())}:${pad(clock.getUTCMinutes())}:${pad(clock.getUTCSeconds())}`;
      return { wall, offset, date: dayText(day), time, turn, dayStart };
    },
    dateAt(instant) {
      return dayText(Math.floor(at(instant).wall / DAY));
    },
    instantsAt(wall) {
      if (!Number.isInteger(wall)) throw outOfRange();
      checkDay(Math.floor(wall / DAY));
      return instantsOf(wall);
    },
    startOfDay(day) {
      checkDay(day);
      return Math.min(...instantsOf(day * DAY));
    },
  };
}

/**
 * La hora de reloj con el adelanto preguntado en los bordes de cada hora UTC (ver `series`). Una
 * hora cuyos dos bordes tienen distinto adelanto es la de un cambio: ahí se pregunta por el instante.
 */
function byHour(ask: (instant: number) => number): (instant: number) => number {
  const edges = new Map<number, number>();
  const edge = (hour: number): number => {
    const known = edges.get(hour);
    if (known !== undefined) return known;
    const instant = hour * HOUR;
    const offset = ask(instant) - instant;
    edges.set(hour, offset);
    return offset;
  };
  return (instant) => {
    const hour = Math.floor(instant / HOUR);
    const offset = edge(hour);
    return offset === edge(hour + 1) ? instant + offset : ask(instant);
  };
}
