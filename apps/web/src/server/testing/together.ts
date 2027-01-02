/**
 * Each one that arrives waits until `many` are there at once, and from then on nobody waits. It proves that they are asked
 * for together without measuring time: on a slow computer it is slower, and says the same.
 */
export function untilTogether(many: number): () => Promise<void> {
  let arrived = 0;
  let open: () => void = () => undefined;
  const all = new Promise<void>((done) => {
    open = done;
  });
  return () => {
    arrived += 1;
    if (arrived === many) open();
    return all;
  };
}
