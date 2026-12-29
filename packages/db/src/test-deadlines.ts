/**
 * The pool deadlines in the tests, without a clock (point 3; ADR 0115).
 *
 * A test of the deadline of a statement or of a connection needs something not to respond, and the
 * deadline to cut it. With a real short deadline (300 ms), all the healthy work the test does
 * through the same pool (opening the connection, `begin`, an `insert`, `select 1`) runs against that
 * deadline, and a process busy for a while cuts it: on coming back Node serves the clock first and
 * then the network, so a statement that had already answered is given up as expired. Two statements
 * of the same transaction also share the connection's deadline, so the healthy cannot be set apart
 * from what gets stuck with a different scope.
 *
 * This separates the two things. Whoever uses it gives the pool deadlines no real clock reaches
 * (hours) and tells the clock here which they are: the clocks the pool sets with those deadlines do
 * not run, they are kept. The healthy never fires them, however slow the machine is. What does not
 * respond (the stuck middleman, `startStallingProxy`) waits for the test to release its deadline
 * (`fire`), after seeing (`armed`) that the pool set it with the deadline the rule dictates. That
 * way the test looks at the rule (which deadline each statement carries) and not at how long it
 * takes.
 *
 * It only takes the clocks whose deadline is one of those given to it: the rest of the process
 * clocks (Vitest's, those of the pool that are not of these deadlines) go through as is. Each
 * deadline has to be a number no other test clock uses.
 *
 * This file is only used by test code.
 */

/** A clock set with one of the controlled deadlines, which has not yet run or been canceled. */
interface Armed {
  readonly ms: number;
  readonly run: () => void;
}

export interface DeadlineClock {
  /** The deadlines of the clocks set now, from the oldest to the newest. */
  pending(): number[];
  /** All the deadlines set since the last `forget`, also those already canceled. */
  history(): number[];
  /** Forgets what was set so far (the history and the pending clocks). */
  forget(): void;
  /**
   * Waits for the fact that there is some clock set and returns their deadlines. Without a time
   * limit: the test deadline cuts it, which runs out if what the test waits for never happens.
   */
  armed(): Promise<number[]>;
  /**
   * The same, until the set deadlines meet `fact`. For when the pool sets other clocks before the
   * statement's (requesting a connection sets its own and cancels it on getting it).
   */
  until(fact: (pending: number[]) => boolean): Promise<number[]>;
  /** Releases the deadline of all the clocks set with `ms`, as if it had passed. */
  fire(ms: number): number;
  /** Gives back the real clocks. */
  restore(): void;
}

/**
 * Something that `clearTimeout` and those that look at the clock (`unref`) accept as if it were
 * Node's.
 */
class HeldTimer {
  unref(): this {
    return this;
  }
  ref(): this {
    return this;
  }
  hasRef(): boolean {
    return true;
  }
  refresh(): this {
    return this;
  }
  [Symbol.toPrimitive](): number {
    return -1;
  }
}

export function controlDeadlines(limits: readonly number[]): DeadlineClock {
  const controlled = new Set(limits);
  if (controlled.size === 0 || limits.some((ms) => !Number.isSafeInteger(ms) || ms < 1_000)) {
    throw new TypeError("controlDeadlines: pass whole numbers of at least 1000 ms");
  }
  const realSet = globalThis.setTimeout;
  const realClear = globalThis.clearTimeout;
  const pending = new Map<HeldTimer, Armed>();
  let history: number[] = [];

  const set = (handler: unknown, ms?: number, ...args: unknown[]): unknown => {
    if (ms === undefined || !controlled.has(ms) || typeof handler !== "function") {
      return Reflect.apply(realSet, globalThis, [handler, ms, ...args]);
    }
    const timer = new HeldTimer();
    history.push(ms);
    pending.set(timer, { ms, run: () => Reflect.apply(handler, undefined, args) });
    return timer;
  };
  const clear = (timer: unknown): void => {
    if (timer instanceof HeldTimer) {
      pending.delete(timer);
      return;
    }
    Reflect.apply(realClear, globalThis, [timer]);
  };
  globalThis.setTimeout = set as unknown as typeof setTimeout;
  globalThis.clearTimeout = clear as unknown as typeof clearTimeout;

  return {
    pending: () => [...pending.values()].map((armed) => armed.ms),
    history: () => [...history],
    forget() {
      pending.clear();
      history = [];
    },
    async until(fact) {
      for (;;) {
        const now = [...pending.values()].map((armed) => armed.ms);
        if (fact(now)) return now;
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
    },
    armed() {
      return this.until((now) => now.length > 0);
    },
    fire(ms) {
      const due = [...pending].filter(([, armed]) => armed.ms === ms);
      for (const [timer, armed] of due) {
        pending.delete(timer);
        armed.run();
      }
      return due.length;
    },
    restore() {
      globalThis.setTimeout = realSet;
      globalThis.clearTimeout = realClear;
      pending.clear();
    },
  };
}
