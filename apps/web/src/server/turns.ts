/** Runs a task when it is its turn. */
export type Turns = <T>(task: () => Promise<T>) => Promise<T>;

/**
 * At most `cap` tasks at a time, in the order they asked. Whoever makes several questions at once shares
 * one: what each question asks its source for counts against the same cap (ADR 0437). A task never asks for
 * another turn of the same: it would wait for itself.
 */
export function turnsOf(cap: number): Turns {
  const waiting: (() => void)[] = [];
  let free = Math.max(1, cap);
  return async (task) => {
    if (free > 0) free -= 1;
    else await new Promise<void>((start) => waiting.push(start));
    try {
      return await task();
    } finally {
      // The turn goes straight to the next one: nobody who arrives now gets ahead of it.
      const next = waiting.shift();
      if (next === undefined) free += 1;
      else next();
    }
  };
}

/** Asks for something, or waits for what somebody is already asking with the same key. */
export type Shared = <T>(key: string, ask: () => Promise<T>) => Promise<T>;

/**
 * What is asked for twice at the same time is asked for once (ADR 0481). It keeps nothing: once it is answered,
 * whoever comes later asks again. Whoever shares one asks in the name of the same person.
 */
export function sharedAsks(): Shared {
  const asking = new Map<string, Promise<unknown>>();
  return <T>(key: string, ask: () => Promise<T>) => {
    const known = asking.get(key);
    // The key says everything that is asked, so what it gives is of the same type.
    if (known !== undefined) return known as Promise<T>;
    const answer = ask().finally(() => asking.delete(key));
    asking.set(key, answer);
    return answer;
  };
}
