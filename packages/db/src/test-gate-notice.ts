/**
 * The notice of whoever waits at the gate (ADR 0102). Without this, in a real run only the final
 * error is seen, after 15 minutes: whoever looks at the terminal does not know whether the file is
 * waiting, who makes it wait or since when.
 *
 * It is a notice, not a log: the first comes out as soon as the file starts waiting and the next
 * ones are spaced double each time, up to a cap. Each notice names who holds the slots and who
 * holds admission (with how long they have been silent), so a stopped process is seen even if the
 * gate does not cut it. The clock and the output come in as parameters: the test does not depend on
 * how long the machine takes.
 */

import { acquireLease, describeGateHolders, type GateOptions, type Lease } from "./test-gate";

/** How long passes between the first notice and the second (then it doubles). */
export const DEFAULT_NOTICE_MS = 30_000;
/** The most the notices of whoever keeps waiting are spaced. */
export const MAX_NOTICE_MS = 5 * 60_000;

export interface WaitNoticeOptions {
  /** Who waits (the test file). */
  readonly label: string;
  /** How many slots it asks for. */
  readonly size: number;
  /** Who has the slots and admission today, said in one sentence. */
  readonly describe: () => Promise<string>;
  /** Where the line comes out. */
  readonly write: (line: string) => void;
  /** Between the first notice and the second. The following ones double up to `maxGapMs`. */
  readonly firstGapMs?: number;
  readonly maxGapMs?: number;
  /** The clock (milliseconds). */
  readonly now?: () => number;
}

export interface WaitNotifier {
  /** It is passed to `acquireLease` as `onWait`: it receives why the attempt did not get in. */
  readonly onWait: (reason: string) => void;
  /** It finishes when the notices already sent have finished being written. */
  idle(): Promise<void>;
  /** How many notices came out. */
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
 * Asks for the reservation with the notice set: it is what each test file does
 * (`test-gate-setup.ts`) and the child process of the gate tests, so what the tests see is what a
 * real run sees. `gate`'s `onWait` keeps being called on each attempt that does not get in.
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
  // So that a notice on the way does not come out after the file has already started.
  await notifier.idle();
  return lease;
}
