/**
 * The times and the curves of the theme (ADR 0141 and 0305). They are apart, without importing
 * anything, because the shell of the app reads them in the browser: from the entry of the package
 * they would bring along all of it, its validator included.
 */

/**
 * Durations in milliseconds. With reduced motion they are all zero. How the interface answers (ADR
 * 0305): `fast` takes away a dialog, `base` opens a menu and changes a color, `slide` moves the mark
 * of what is chosen and `panel` brings in a large surface.
 */
export const durationScale = {
  fast: 100,
  base: 150,
  slide: 240,
  slow: 300,
  panel: 340,
  pulse: 2000,
} as const;

/** Curves, as the four points of a cubic Bézier. */
export const easingScale = {
  standard: [0.4, 0, 0.2, 1],
  enter: [0, 0, 0.2, 1],
  exit: [0.4, 0, 1, 1],
  /** Starts fast and brakes: whatever comes to its place. */
  arrive: [0.23, 1, 0.32, 1],
  /** A large surface brakes for longer. */
  panel: [0.32, 0.72, 0, 1],
  pulse: [0.4, 0, 0.6, 1],
} as const;
