/**
 * One at a time per key in this process: a call with the same key waits for the previous one. The
 * password change by link uses it, so one link sent many times does not fill everyone's hashing queue.
 */
const running = new Map<string, Promise<unknown>>();

export async function oneAtATime<T>(key: string, run: () => Promise<T>): Promise<T> {
  const before = running.get(key) ?? Promise.resolve();
  // A failure in the previous call does not stop the next one from running.
  const mine = before.then(run, run);
  running.set(key, mine);
  try {
    return await mine;
  } finally {
    if (running.get(key) === mine) running.delete(key);
  }
}
