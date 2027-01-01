/**
 * A bullet made before the zones, in version 2 (ADR 0376): it keeps its drawing, and the ranges it had
 * by hand become its zones, so that they are changed on the page like those of any other.
 */
import { MAX_RANGES } from "./scale";
import { STATES, type State } from "./zones";

type Options = Readonly<Record<string, unknown>>;

const finite = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

/**
 * Each range went up to its limit, and what goes past the last one was still of the last range: that
 * limit starts no zone, and only says how far the scale goes. They went from the worst to the best,
 * upward unless going down is what is good.
 */
export function withZones({ ranges, ...options }: Options): Options {
  const limits = [...new Set(Array.isArray(ranges) ? ranges.filter(finite) : [])]
    .sort((a, b) => a - b)
    .slice(0, MAX_RANGES);
  const end = limits.at(-1);
  if (end === undefined) return { form: "plain", ...options };
  const best: readonly State[] = STATES.slice(0, limits.length);
  const states = options.goodWhen === "down" ? best : [...best].reverse();
  return {
    form: "plain",
    ...options,
    // A single range tells nothing apart.
    ...(limits.length < 2
      ? {}
      : {
          zones: states.map((is, at) => ({
            name: "",
            from: at === 0 ? null : (limits[at - 1] ?? null),
            is,
          })),
        }),
    scaleTo: end,
  };
}
