/**
 * El aviso de quien espera en la compuerta (ADR 0102). Sin esto, en una corrida real solo se ve el
 * error final, a los 15 minutos: quien mira la terminal no sabe si el archivo espera, quién lo
 * hace esperar ni desde cuándo.
 *
 * Es un aviso, no un registro: el primero sale en cuanto el archivo empieza a esperar y los
 * siguientes se espacian el doble cada vez, hasta un tope. Cada aviso nombra a quien tiene los
 * lugares y a quien tiene la admisión (con cuánto lleva sin hablar), así que un proceso detenido
 * se ve aunque la compuerta no lo corte. El reloj y la salida entran por parámetro: la prueba no
 * depende de cuánto tarda la máquina.
 */

import { acquireLease, describeGateHolders, type GateOptions, type Lease } from "./test-gate";

/** Cuánto pasa entre el primer aviso y el segundo (después se duplica). */
export const DEFAULT_NOTICE_MS = 30_000;
/** Lo más que se espacian los avisos de quien sigue esperando. */
export const MAX_NOTICE_MS = 5 * 60_000;

export interface WaitNoticeOptions {
  /** Quién espera (el archivo de pruebas). */
  readonly label: string;
  /** Cuántos lugares pide. */
  readonly size: number;
  /** Quién tiene hoy los lugares y la admisión, dicho en una frase. */
  readonly describe: () => Promise<string>;
  /** Dónde sale la línea. */
  readonly write: (line: string) => void;
  /** Entre el primer aviso y el segundo. Los siguientes se duplican hasta `maxGapMs`. */
  readonly firstGapMs?: number;
  readonly maxGapMs?: number;
  /** El reloj (milisegundos). */
  readonly now?: () => number;
}

export interface WaitNotifier {
  /** Se pasa a `acquireLease` como `onWait`: recibe por qué no entró el intento. */
  readonly onWait: (reason: string) => void;
  /** Termina cuando los avisos que ya salieron terminaron de escribirse. */
  idle(): Promise<void>;
  /** Cuántos avisos salieron. */
  readonly count: number;
}

export function waitNotifier(options: WaitNoticeOptions): WaitNotifier {
  const now = options.now ?? Date.now;
  const maxGap = options.maxGapMs ?? MAX_NOTICE_MS;
  let gap = options.firstGapMs ?? DEFAULT_NOTICE_MS;
  let startedAt: number | null = null;
  let nextAt = 0;
  let count = 0;
  const writing = new Set<Promise<void>>();

  const notice = (reason: string, waitedMs: number): Promise<void> =>
    options
      .describe()
      .catch(() => "no se pudo leer")
      .then((holders) => {
        options.write(
          `[mixto test] ${options.label} espera su reserva de ${options.size} lugares ` +
            `desde hace ${(waitedMs / 1000).toFixed(0)} s: ${reason}. Tienen lugares: ${holders}`,
        );
      });

  return {
    onWait(reason) {
      const at = now();
      startedAt ??= at;
      if (at < nextAt) return;
      nextAt = at + gap;
      gap = Math.min(maxGap, gap * 2);
      count += 1;
      const written = notice(reason, at - startedAt).finally(() => writing.delete(written));
      writing.add(written);
    },
    async idle() {
      await Promise.all([...writing]);
    },
    get count() {
      return count;
    },
  };
}

/**
 * Pide la reserva con el aviso puesto: es lo que hace cada archivo de pruebas (`test-gate-setup.ts`)
 * y el proceso hijo de las pruebas de la compuerta, así que lo que ven las pruebas es lo que ve una
 * corrida real. `onWait` de `gate` sigue llamándose en cada intento que no entra.
 */
export async function acquireLeaseWithNotices(
  size: number,
  gate: GateOptions,
  notice: {
    readonly write: (line: string) => void;
    readonly firstGapMs?: number;
    readonly maxGapMs?: number;
    readonly now?: () => number;
  },
): Promise<Lease> {
  const notifier = waitNotifier({
    label: gate.label,
    size,
    describe: () => describeGateHolders(gate),
    ...notice,
  });
  const lease = await acquireLease(size, {
    ...gate,
    onWait: (reason) => {
      gate.onWait?.(reason);
      notifier.onWait(reason);
    },
  });
  // Que un aviso en camino no salga después de que el archivo ya empezó.
  await notifier.idle();
  return lease;
}
