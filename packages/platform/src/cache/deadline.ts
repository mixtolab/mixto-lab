/**
 * Plazo por operación para la caché (ADR 0083, "Cambios de la revisión").
 *
 * El contrato `Cache` no tiene cómo cancelar una operación, y un adaptador puede quedarse sin
 * responder (la red se cortó sin aviso, la fila está tomada por otro). Quien espera esa respuesta
 * sin plazo se queda esperando para siempre. Aquí se pone el plazo del lado de quien espera, con
 * un reloj de este proceso: no depende de que la operación ni nadie más responda.
 *
 * La operación no se cancela: deja de esperarse. Puede llegar a la caché después, y quien la
 * lanzó ya no se entera. Tampoco suelta lo que el adaptador tenga tomado (una conexión, por
 * ejemplo): eso lo tiene que cortar el adaptador con su propio plazo.
 */
import { AppError } from "@mixto/core";
import type { Cache, CacheSetOptions, JsonValue } from "./types";

/** Lo más que se espera, por defecto, a una operación de la caché de la instalación. */
export const CACHE_OPERATION_MS = 10_000;

/**
 * Espera `work`, pero no más que `limitMs`. Pasado el plazo falla con un error `internal`, igual
 * que si el almacenamiento hubiera dado un error. Si `work` responde antes, entrega lo suyo.
 */
export function withDeadline<T>(work: Promise<T>, limitMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(
        new AppError("internal", "The storage did not answer in time", {
          details: { reason: "storage_operation_timeout", limitMs },
        }),
      );
    }, limitMs);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/**
 * La misma caché, con plazo en cada operación sobre una clave. `prune` no lleva plazo: borra de
 * una vez todo lo vencido y tarda lo que haya que borrar; la llama la limpieza, no una petición.
 *
 * Es para quien usa la caché directo desde una petición (leer o cambiar una entrada). **No se le
 * pasa a `createResultCache`**, que pone sus propios plazos y necesita ver la respuesta de
 * verdad de cada operación: con ella cuenta las renovaciones que siguen sin responder (su tope)
 * y suelta el reclamo que llegó tarde. Detrás de este plazo una operación colgada parecería
 * terminada mientras sigue ocupando su conexión.
 */
export function createDeadlineCache(cache: Cache, operationMs: number = CACHE_OPERATION_MS): Cache {
  return {
    get<T extends JsonValue = JsonValue>(key: string): Promise<T | undefined> {
      return withDeadline(cache.get<T>(key), operationMs);
    },
    set(key: string, value: JsonValue, options?: CacheSetOptions): Promise<void> {
      return withDeadline(cache.set(key, value, options), operationMs);
    },
    setIfAbsent(key: string, value: JsonValue, options?: CacheSetOptions): Promise<boolean> {
      return withDeadline(cache.setIfAbsent(key, value, options), operationMs);
    },
    renewIfOwner(key: string, owner: string, options: { ttlMs: number }): Promise<boolean> {
      return withDeadline(cache.renewIfOwner(key, owner, options), operationMs);
    },
    releaseIfOwner(key: string, owner: string): Promise<boolean> {
      return withDeadline(cache.releaseIfOwner(key, owner), operationMs);
    },
    delete(key: string): Promise<void> {
      return withDeadline(cache.delete(key), operationMs);
    },
    prune(): Promise<number> {
      return cache.prune();
    },
  };
}
