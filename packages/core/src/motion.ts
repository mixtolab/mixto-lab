/**
 * The times and the curves of the theme (ADR 0141 and 0305). They are apart, without importing
 * anything, because the shell of the app reads them in the browser: from the entry of the package
 * they would bring along all of it, its validator included.
 */

/**
 * Durations in milliseconds. With reduced motion they are all zero. `base` changes a color. From
 * `tip` on, each one is of a single movement (ADR 0305).
 */
export const durationScale = {
  fast: 100,
  base: 150,
  slow: 300,
  pulse: 2000,
  /** A help text appears, or a checkbox gives while it is pressed. */
  tip: 120,
  menu: 160,
  /** What dims the page behind a dialog. */
  veil: 180,
  /** A card rises under the pointer. */
  lift: 200,
  /** The content of a tab and the line under its name. */
  tab: 260,
  dialog: 260,
  switch: 280,
  sheet: 340,
  /** The blocks of a screen. */
  rise: 360,
  /** A point that pops. */
  pop: 420,
  /** A bar grows. */
  grow: 800,
} as const;

/** Curves, as the four points of a cubic Bézier. */
export const easingScale = {
  standard: [0.4, 0, 0.2, 1],
  enter: [0, 0, 0.2, 1],
  exit: [0.4, 0, 1, 1],
  /** Starts fast and brakes: whatever comes to its place. */
  arrive: [0.23, 1, 0.32, 1],
  /** A large surface brakes for longer. */
  sheet: [0.32, 0.72, 0, 1],
  /** Goes past its place and comes back. */
  spring: [0.34, 1.56, 0.64, 1],
  pulse: [0.4, 0, 0.6, 1],
} as const;
