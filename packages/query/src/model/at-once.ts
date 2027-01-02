/**
 * Asks at once for what does not depend on each other, and gives it in the order it was asked for.
 *
 * It waits for all of them, also when one fails: whoever starts again with another place, or with data
 * that changed, never does it with statements of the previous attempt still running. Of several
 * failures the one that counts is the first in order, not the first to arrive: the same question
 * always fails the same.
 */
export async function atOnce<T>(asks: Iterable<() => Promise<T>>): Promise<T[]> {
  const settled = await Promise.allSettled([...asks].map(async (ask) => await ask()));
  return settled.map((one) => {
    if (one.status === "rejected") throw one.reason;
    return one.value;
  });
}
