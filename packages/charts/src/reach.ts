/**
 * How far a value axis goes at least (`reach` of the axis, ADR 0336): whoever builds the page may
 * want two charts to be read at the same height, or a rate always seen against its whole. A value
 * that goes further is never cut: the axis follows it.
 */
type Dict = Record<string, unknown>;

export interface Reach {
  readonly from?: number | undefined;
  readonly to?: number | undefined;
}

const isEnd = (value: unknown) => value === undefined || Number.isFinite(value);
export const isReach = (value: unknown): value is Reach =>
  value !== null &&
  typeof value === "object" &&
  isEnd((value as Reach).from) &&
  isEnd((value as Reach).to);

/** The ends of an axis from those of its values. Without `scale` it always holds zero. */
export function endsOf(axis: Dict, ends: { readonly min: number; readonly max: number }) {
  const { from, to } = (axis.reach as Reach | undefined) ?? {};
  const zero = axis.scale === true ? [] : [0];
  return {
    min: Math.min(ends.min, ...zero, from ?? ends.min),
    max: Math.max(ends.max, ...zero, to ?? ends.max),
  };
}

/** The axis as the library receives it: what does not reach further than its values changes nothing. */
export function reached(axis: Dict): Dict {
  const { reach, ...rest } = axis;
  if (reach === undefined) return axis;
  type Ends = { min: number; max: number };
  const further = (end: keyof Ends) => (ends: Ends) => {
    const { reach: _none, ...plain } = axis;
    const own = endsOf(axis, ends)[end];
    return own === endsOf(plain, ends)[end] ? null : own;
  };
  return { ...rest, min: further("min"), max: further("max") };
}
