/**
 * Cuándo vence un resultado guardado (tarea 10 de F1, ADR 0041). Calcula, para una política de
 * caché y el instante en que se guardó el resultado, hasta cuándo vale.
 *
 * - `duration`: el instante de guardado más la duración.
 * - `daily_at`: la próxima vez que el reloj de la zona marca la hora de la política, estrictamente
 *   después del instante de guardado. La zona es la del espacio y llega por parámetro: aquí no se
 *   fija ninguna.
 * - `manual`: no vence (`null`). La instalación le pone un tope de vida aparte.
 * - `none`: nunca vale (vence en el mismo instante en que se guardó).
 *
 * Los cambios de hora no corren nada que no deban. Una hora que no existe ese día (el reloj salta
 * de las 02:00 a las 03:00) vence cuando termina el salto, en la primera hora que existe después:
 * las 02:30 de ese día vencen a las 03:00 (lo decidió el equipo, decisión 4 de otro cambio). Una hora que
 * ocurre dos veces (el reloj retrocede) vale en su primera ocurrencia si todavía no pasó, y si no,
 * en la segunda.
 */
import {
  AppError,
  type CachePolicy,
  cacheTimeMinutes,
  type ZoneClock,
  zoneClock,
} from "@mixto/core";
import { addDays, dayNumber } from "./dates";

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;

/** Los instantes en que el reloj de la zona marca esa hora ese día, preguntados al lector. */
function instantsOn(clock: ZoneClock, date: string, minutesOfDay: number): number[] {
  // Esa fecha y hora leídas como si fueran UTC: es la hora de reloj que se busca.
  return clock.instantsAt(dayNumber(date) * DAY_MS + minutesOfDay * MINUTE_MS);
}

/**
 * Los instantes en que el reloj de la zona marca esa hora ese día, de menor a mayor: uno casi
 * siempre, dos si la hora ocurre dos veces, y si no existe, el instante en que termina el salto
 * (las 02:30 de un salto de 02:00 a 03:00 dan las 03:00). La zona la lee el lector de
 * `@mixto/core` (ADR 0187).
 */
export function instantsAtLocalTime(
  timezone: string,
  date: string,
  minutesOfDay: number,
): number[] {
  return instantsOn(zoneClock(timezone), date, minutesOfDay);
}

/**
 * Hasta cuándo vale un resultado guardado en `storedAt`. `null` es "sin vencimiento". Una zona
 * que no existe es un error del servidor.
 */
export function cacheExpiresAt(policy: CachePolicy, storedAt: Date, timezone: string): Date | null {
  switch (policy.kind) {
    case "none":
      return storedAt;
    case "manual":
      return null;
    case "duration":
      return new Date(storedAt.getTime() + policy.seconds * 1000);
    case "daily_at": {
      const minutes = cacheTimeMinutes(policy.time);
      const clock = zoneClock(timezone);
      const today = clock.dateAt(storedAt.getTime());
      // Hoy, mañana y pasado: con eso alcanza para cualquier salto del reloj.
      for (let ahead = 0; ahead <= 2; ahead += 1) {
        const next = instantsOn(clock, addDays(today, ahead), minutes).find(
          (instant) => instant > storedAt.getTime(),
        );
        if (next !== undefined) return new Date(next);
      }
      throw new AppError("internal", "The next cache expiry could not be computed");
    }
  }
}
