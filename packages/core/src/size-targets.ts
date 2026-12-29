/**
 * Size targets (F0 task 17): what scale is measured against in every phase. They are hypotheses,
 * not promises: each phase measures against them at its close and corrects them with what was
 * measured. The explanation and the record of measurements are in `docs/size-targets.md`; a test
 * requires that document and these numbers to say the same.
 *
 * They are product targets, not limits: nothing in the app refuses to go past them. The limits that
 * cut (rows, bytes, time) are configuration of each installation.
 */

export const SIZE_NAMES = ["small", "medium", "large"] as const;
export type SizeName = (typeof SIZE_NAMES)[number];

export interface SizeTarget {
  /** People using the app at the same time (opening pages, filtering, asking). */
  concurrentUsers: number;
  /** Pages published in the installation, adding up all its workspaces. */
  pages: number;
  /** Rows that a single query brings to the engine and stores in cache. Fewer reach the screen. */
  rowsPerQuery: number;
  /** Refreshes, alerts and scheduled deliveries that run in one hour. */
  schedulesPerHour: number;
  /** Size of our own store (materializations and uploaded files), in gigabytes. */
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
 * The memory of an instance of each size and how shapes use it (ADR 0175). The machine comes from
 * the table «A quién le calza cada talla» of `docs/size-targets.md`; the split is a proposal, and
 * the document says where each number comes from (section «La memoria de una instancia», which a
 * test compares with this).
 *
 * The threads and their cap are the factory values of `SHAPE_WORKERS` and `SHAPE_WORKER_MEMORY_MB`
 * when the installation says its size (`INSTALLATION_SIZE`). With those values, the heaviest shape
 * the document admits, in all threads at once, leaves the process within `appMemoryMb`:
 * `packages/query/src/measure/shape-measure.ts --hilo --talla=<size>` measures it and
 * `shape-measure.test.ts` requires it.
 */
export interface SizeMachine {
  /** Resident memory that the app process can have on an instance, in MiB. */
  appMemoryMb: number;
  /** Threads that compute shapes at once. */
  shapeWorkers: number;
  /** Memory cap of each thread (V8's old space), in MiB. */
  shapeWorkerMemoryMb: number;
  /**
   * The most that the rows of the shape requests in progress (waiting or running) take up, added
   * together, in MiB, according to `resultMemoryBytes` (`@mixto/query`). The heaviest factory shape
   * fits, and with this queue full the memory is still within `appMemoryMb` (ADR 0175, «Cuarta
   * ronda»).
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
 * What the app server takes up without shapes, in MiB, rounded up: what is left of `appMemoryMb` is
 * for the shapes. Measured in ADR 0175 («Tercera ronda»).
 */
export const APP_SERVER_MEMORY_MB = 256;
