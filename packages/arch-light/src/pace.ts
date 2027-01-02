/** Whether this computer can draw the light, and how well it keeps up with it (ADR 0355). */

/**
 * The names browsers give to a graphics card that is imitated by the processor. They are asked for
 * by name because `failIfMajorPerformanceCaveat` lets the one of Chrome through.
 */
const IMITATED = /swiftshader|llvmpipe|softpipe|lavapipe|software|basic render driver|gdi generic/i;

export const isImitated = (card: string): boolean => IMITATED.test(card);

/** `detail`: the part of the points that is drawn. `late`: the slow time that has been piling up. */
export interface Pace {
  detail: number;
  late: number;
  tired: boolean;
}

export const FRESH: Pace = { detail: 1, late: 0, tired: false };

const SOFTEST = 0.45;
/** Slower than this it is noticed, and fewer points are drawn. */
const SLOW_MS = 24;
/** With the fewest points, slower than this it jumps. A browser that saves battery goes at 33. */
const JERKY_MS = 50;
/** So much slow time is no longer a stumble. */
const PATIENCE_MS = 1_200;
/** What a single frame can count for: the page may have been busy with something else. */
const STUMBLE_MS = 400;

/** A slow computer gets a softer picture; if that is not enough, a still one. */
export function paceAfter(pace: Pace, waited: number): Pace {
  const softest = pace.detail <= SOFTEST;
  const slow = waited > (softest ? JERKY_MS : SLOW_MS);
  const late = slow
    ? pace.late + Math.min(waited, STUMBLE_MS)
    : Math.max(0, pace.late - waited / 2);
  if (late <= PATIENCE_MS) return { ...pace, late };
  return softest
    ? { ...pace, late: 0, tired: true }
    : { ...pace, late: 0, detail: pace.detail * 0.75 };
}
