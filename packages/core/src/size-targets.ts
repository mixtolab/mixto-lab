/**
 * Metas de tamaño (F0 tarea 17): contra qué se mide la escala en todas las fases. Son
 * hipótesis, no promesas: cada fase mide contra ellas en su cierre y las corrige con lo medido.
 * La explicación y el registro de mediciones están en `docs/metas-de-tamano.md`; una prueba
 * exige que ese documento y estos números digan lo mismo.
 *
 * Son metas del producto, no límites: nada en la app se niega a pasar de ellas. Los límites
 * que cortan (filas, bytes, tiempo) son configuración de cada instalación.
 */

export const SIZE_NAMES = ["small", "medium", "large"] as const;
export type SizeName = (typeof SIZE_NAMES)[number];

export interface SizeTarget {
  /** Personas usando la app al mismo tiempo (abriendo páginas, filtrando, preguntando). */
  concurrentUsers: number;
  /** Páginas publicadas en la instalación, sumando todos sus espacios. */
  pages: number;
  /** Filas que una sola consulta trae al motor y guarda en caché. A la pantalla llega menos. */
  rowsPerQuery: number;
  /** Refrescos, alertas y envíos programados que corren en una hora. */
  schedulesPerHour: number;
  /** Tamaño del almacén propio (materializaciones y archivos cargados), en gigabytes. */
  ownStoreGb: number;
}

export const SIZE_TARGETS: Readonly<Record<SizeName, Readonly<SizeTarget>>> = Object.freeze({
  small: Object.freeze({
    concurrentUsers: 10,
    pages: 50,
    rowsPerQuery: 100_000,
    schedulesPerHour: 60,
    ownStoreGb: 5,
  }),
  medium: Object.freeze({
    concurrentUsers: 100,
    pages: 500,
    rowsPerQuery: 1_000_000,
    schedulesPerHour: 600,
    ownStoreGb: 50,
  }),
  large: Object.freeze({
    concurrentUsers: 500,
    pages: 5_000,
    rowsPerQuery: 5_000_000,
    schedulesPerHour: 3_000,
    ownStoreGb: 500,
  }),
});

/**
 * La memoria de una instancia de cada talla y cómo la usan las formas (ADR 0175). La máquina sale
 * de la tabla «A quién le calza cada talla» de `docs/metas-de-tamano.md`; el reparto es propuesta,
 * y el documento dice de dónde sale cada número (sección «La memoria de una instancia», que una
 * prueba compara con esto).
 *
 * Los hilos y su tope son los valores de fábrica de `SHAPE_WORKERS` y `SHAPE_WORKER_MEMORY_MB`
 * cuando la instalación dice su talla (`INSTALLATION_SIZE`). Con esos valores, la forma más pesada
 * que el documento admite, en todos los hilos a la vez, deja al proceso dentro de `appMemoryMb`:
 * lo mide `packages/query/src/measure/shape-measure.ts --hilo --talla=<talla>` y
 * `shape-measure.test.ts` lo exige.
 */
export interface SizeMachine {
  /** Memoria residente que puede tener el proceso de la app en una instancia, en MiB. */
  appMemoryMb: number;
  /** Hilos que calculan formas a la vez. */
  shapeWorkers: number;
  /** Tope de memoria de cada hilo (el montón viejo de V8), en MiB. */
  shapeWorkerMemoryMb: number;
  /**
   * Lo más que ocupan, sumadas, las filas de los pedidos de formas en curso (esperando o corriendo),
   * en MiB, según `resultMemoryBytes` (`@mixto/query`). Cabe la forma más pesada de fábrica, y con
   * esta cola llena la memoria sigue dentro de `appMemoryMb` (ADR 0175, «Cuarta ronda»).
   */
  shapeRowsMb: number;
}

export const SIZE_MACHINES: Readonly<Record<SizeName, Readonly<SizeMachine>>> = Object.freeze({
  small: Object.freeze({
    appMemoryMb: 1152,
    shapeWorkers: 1,
    shapeWorkerMemoryMb: 256,
    shapeRowsMb: 96,
  }),
  medium: Object.freeze({
    appMemoryMb: 3072,
    shapeWorkers: 2,
    shapeWorkerMemoryMb: 1024,
    shapeRowsMb: 768,
  }),
  large: Object.freeze({
    appMemoryMb: 3072,
    shapeWorkers: 2,
    shapeWorkerMemoryMb: 1024,
    shapeRowsMb: 768,
  }),
});

/**
 * Lo que ocupa el servidor de la app sin formas, en MiB, redondeado hacia arriba: lo que queda de
 * `appMemoryMb` es para las formas. Medido en el ADR 0175 («Tercera ronda»).
 */
export const APP_SERVER_MEMORY_MB = 256;
