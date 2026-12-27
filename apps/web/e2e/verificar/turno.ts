/**
 * De dos órdenes de verificación a la vez sobre la misma copia, la segunda no entra (ADR 0148).
 * Las órdenes que leen el estado y después escriben (`arrancar`, `manejar`, `fuente`, `limpiar`)
 * corren con este turno.
 *
 * El candado es el de servidor de los recorridos (`withServerLock`): de una sesión de Postgres, así
 * que si el proceso muere se suelta solo. Ese candado espera sin plazo; aquí lo corta `plazo`. Si
 * vence, la orden falla y, aunque el candado le llegue después, su trabajo ya no corre.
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
 * Falla si `trabajo` no termina en `plazo`. No lo cancela: es para una orden que, al fallar,
 * termina el proceso, y con él se cierran sus conexiones. Lo que quede a medias se repite.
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
