/** A clock that only advances when the test asks for it. */
export interface ManualClock {
  now: () => Date;
  advance(ms: number): void;
  set(at: Date): void;
}

export function createManualClock(start = new Date("2030-01-01T00:00:00.000Z")): ManualClock {
  let current = start.getTime();
  return {
    now: () => new Date(current),
    advance(ms) {
      current += ms;
    },
    set(at) {
      current = at.getTime();
    },
  };
}
