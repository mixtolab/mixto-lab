import { SURFACE } from "./plot";

/** The color something is drawn with, beside its name. */
export const Swatch = ({ color }: { color: string }) => (
  <svg aria-hidden="true" viewBox="0 0 8 8" className="block size-2 shrink-0">
    <circle cx={4} cy={4} r={4} fill={color} />
  </svg>
);

/** The surface of what is usual, behind a line that talks about it. */
export const Usual = ({ color }: { color: string }) => (
  <svg
    aria-hidden="true"
    viewBox="0 0 1 1"
    preserveAspectRatio="none"
    className="pointer-events-none absolute inset-0 block size-full"
  >
    <path d="M0 0H1V1H0Z" fill={color} fillOpacity={SURFACE} />
  </svg>
);
