/** What is said of those within the usual: how many, and from where to where that is (ADR 0413). */
import type { ScatterOptions } from "./options";
import { type Axis, placing, type Reading } from "./read";
import type { Sayer } from "./say";

export interface Quiet {
  /** How far from what is expected is still usual; empty, it is not one figure. */
  readonly figure: string;
  /** Where most of them are, in each measure. */
  readonly range: string;
}

export function quietOf(reading: Reading, chosen: ScatterOptions, say: Sayer): Quiet {
  const { follow, box } = reading.usual.find(({ group }) => group === null) ?? {};
  if (follow) {
    // By times, how far it is changes from one place to another.
    if (chosen.yScale === "times") return { figure: "", range: "" };
    const [low, high] = [follow.low, follow.high];
    const isEven = Math.abs(high + low) < (high - low) * 0.12;
    return {
      figure: isEven
        ? say.t("around", { value: say.expected((high - low) / 2) })
        : say.t("fromTo", { from: say.bareGap(low), to: say.gap(high) }),
      range: "",
    };
  }
  if (!box) return { figure: "", range: "" };
  const range = (axis: Axis) => {
    const [from, to] = box[axis].map(placing[chosen[`${axis}Scale`]].from) as [number, number];
    return say.t("named", {
      name: say[axis].title,
      value: say.t("fromTo", { from: say[axis].bare(from), to: say[axis].value(to) }),
    });
  };
  return { figure: "", range: `${range("x")} · ${range("y")}` };
}

/** How many they are, in words. */
export const quietSaid = ({ kind }: Reading, say: Sayer, number: number): string =>
  say.t(kind === "corners" ? "elsewhere" : "inside", { number, count: say.count(number) });
