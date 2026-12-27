/**
 * Cuándo corre una tarea. En F0 hay una sola forma: cada tantos minutos u horas
 * (`every 1m`, `every 15m`, `every 1h`). Las corridas caen en múltiplos exactos del intervalo
 * contados desde el inicio del tiempo Unix, así dos instancias calculan el mismo turno.
 *
 * Las programaciones de calendario (todos los lunes a las 8 en la zona horaria del espacio)
 * llegan con las tareas programadas de F4, como otra forma de este mismo texto.
 */
const EVERY = /^every ([1-9][0-9]*)(m|h)$/;
const MINUTE = 60_000;

export interface Schedule {
  everyMs: number;
}

export function parseSchedule(text: string): Schedule | undefined {
  const match = EVERY.exec(text);
  if (!match) return undefined;
  const amount = Number(match[1]);
  const unit = match[2];
  if (unit === "m" && amount <= 1440) return { everyMs: amount * MINUTE };
  if (unit === "h" && amount <= 24) return { everyMs: amount * 60 * MINUTE };
  return undefined;
}

/** El primer turno después de `at` (nunca igual): la corrida de ahora ya se tomó. */
export function nextRunAfter(schedule: Schedule, at: Date): Date {
  const step = schedule.everyMs;
  return new Date((Math.floor(at.getTime() / step) + 1) * step);
}
