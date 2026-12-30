/**
 * Of two verification commands at once over the same copy, the second does not get in (ADR 0148).
 * The commands that read the state and then write (`arrancar`, `manejar`, `fuente`, `limpiar`) run
 * with this turn.
 *
 * The lock is the server one of the walkthroughs (`withServerLock`): that of a Postgres session, so
 * if the process dies it releases itself. That lock waits without a deadline; here `plazo` cuts it.
 * If it expires, the command fails and, even if the lock arrives afterwards, its work no longer
 * runs.
 */
import { setTimeout as esperar } from "node:timers/promises";
import { withServerLock } from "@mixto/db/testing";

export const PLAZO_DEL_TURNO = 10_000;

export function conTurno<T>(
  url: string,
  nombre: string,
  trabajo: () => Promise<T>,
  plazo: number = PLAZO_DEL_TURNO,
  motivo = "otra orden de verificación sigue corriendo sobre esta copia",
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let estado: "esperando" | "adentro" | "vencido" = "esperando";
    const reloj = setTimeout(() => {
      estado = "vencido";
      reject(new Error(motivo));
    }, plazo);
    withServerLock(url, nombre, async () => {
      if (estado === "vencido") return null;
      estado = "adentro";
      clearTimeout(reloj);
      return { dado: await trabajo() };
    }).then(
      (hecho) => {
        if (hecho) resolve(hecho.dado);
      },
      (error: unknown) => {
        clearTimeout(reloj);
        reject(error);
      },
    );
  });
}

/**
 * Fails if `trabajo` does not finish within `plazo`. It does not cancel it: it is for a command
 * that, on failing, ends the process, and with it its connections are closed. What is left halfway
 * is repeated.
 */
export async function conPlazo<T>(trabajo: Promise<T>, plazo: number, motivo: string): Promise<T> {
  const fin = new AbortController();
  const vence = esperar(plazo, undefined, { signal: fin.signal }).then(() => {
    throw new Error(motivo);
  });
  try {
    return await Promise.race([trabajo, vence]);
  } finally {
    fin.abort();
    vence.catch(() => {});
  }
}
