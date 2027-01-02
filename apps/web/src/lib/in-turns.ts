/** How long the screen waits, at most, for a piece of work: less than a frame. */
const TURN = 8;

/**
 * Does a long piece of work bit by bit, leaving the screen free between one turn and the next. Each `yield` is a place where it
 * can be left. It gives back how to drop it.
 */
export function inTurns(work: Iterator<unknown>): () => void {
  let timer: ReturnType<typeof setTimeout>;
  const next = () => {
    const until = performance.now() + TURN;
    while (performance.now() < until) if (work.next().done === true) return;
    timer = setTimeout(next, 0);
  };
  timer = setTimeout(next, 0);
  return () => clearTimeout(timer);
}
