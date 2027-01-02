/** What is known of the parts before looking at them one by one. */
import type { FigureTone } from "@mixto/widgets-kit/plot-columns";
import type { FactKey, PartsOptions } from "./options";
import { changeOf, halfOf, type Part, type Reading } from "./reading";
import type { Sayer } from "./say";

/** How it is told apart in the drawing: what came, what went away, or the strength of a part. */
export type Sign = "added" | "gone" | "strong" | "soft" | null;

export interface Fact {
  readonly key: FactKey | "whole";
  readonly label: string;
  readonly figure: string;
  /** The figure is the name of a part: it can be left out when its detail says enough. */
  readonly named: boolean;
  readonly detail: string;
  readonly tone: FigureTone;
  readonly sign: Sign;
  /** The parts it is about. */
  readonly parts: readonly string[];
}

/**
 * What was chosen to be said, in its order; what has no figure is not said. `drawn`: what the
 * drawing says with its strength, to put beside each one how it is seen.
 */
export function factsOf(
  reading: Reading,
  say: Sayer,
  { facts }: Pick<PartsOptions, "facts">,
  drawn: "change" | "half" | "none",
): readonly Fact[] {
  const { adds, parts, below, rest, gone, compares, whole } = reading;
  const { t } = say;
  const total = parts.length + (rest?.count ?? 0);
  const some = (count: number) => t("of", { count: say.count(count), total: say.count(total) });
  const about = (list: readonly Part[]): Pick<Fact, "figure" | "named" | "parts"> => {
    const [only, ...others] = list;
    const keys = list.map(({ key }) => key);
    return only && others.length === 0
      ? { figure: say.name(only), named: true, parts: keys }
      : { figure: some(list.length), named: false, parts: keys };
  };
  const moved = (way: 1 | -1): Omit<Fact, "key"> | null => {
    if (!compares) return null;
    const every = [...parts, ...below, ...(gone ? [gone] : [])];
    const size = (part: Part) => way * (changeOf(part) ?? 0);
    const most = every.reduce<Part | null>(
      (best, part) => (size(part) > (best ? size(best) : 0) ? part : best),
      null,
    );
    if (!most) return null;
    const { amount, tone } = say.change(most);
    const sign = drawn === "change" ? (way > 0 ? "added" : "gone") : null;
    return {
      label: t(way > 0 ? "up" : "down"),
      ...about([most]),
      detail: amount ?? "",
      tone,
      sign,
    };
  };
  const against = (way: 1 | -1): Omit<Fact, "key"> | null => {
    const { value: all } = whole.now;
    if (adds || all === null) return null;
    const list = parts.filter(({ now }) =>
      way > 0 ? (now.value ?? 0) > all : now.value !== null && now.value < all,
    );
    if (list.length === 0) return null;
    return {
      label: t(way > 0 ? "over" : "under", { value: say.whole(whole.now) }),
      ...about(list),
      detail: "",
      tone: "quiet",
      sign: way > 0 ? "added" : "soft",
    };
  };
  const share = (part: Part): string => {
    const found = say.shareOf(part);
    return found === null ? say.value(part.now) : say.share(found);
  };
  const found: Readonly<Record<FactKey, () => Omit<Fact, "key"> | null>> = {
    up: () => moved(1),
    down: () => moved(-1),
    largest: () => {
      const [first, second] = parts;
      if (!first || !second || first.now.value === null) return null;
      return {
        label: t("largest"),
        ...about([first]),
        detail: share(first),
        tone: "quiet",
        sign: null,
      };
    },
    half: () => {
      const making = halfOf(reading);
      const [first] = making;
      // Of two parts, one always makes half of them.
      if (!first || total < 3) return null;
      return {
        label: t("half", { count: making.length }),
        ...about(making),
        detail: making.length === 1 ? share(first) : "",
        tone: "quiet",
        sign: drawn === "half" ? "strong" : null,
      };
    },
    over: () => against(1),
    under: () => against(-1),
  };
  return facts.flatMap(({ says, name, detail }) => {
    const fact = found[says]();
    if (!fact) return [];
    return [{ ...fact, key: says, label: name || fact.label, detail: detail ? fact.detail : "" }];
  });
}

/** The whole, said as one more of them when the drawing has no place for it. */
export function wholeFact(
  { whole }: Reading,
  say: Sayer,
  { totalChange }: Pick<PartsOptions, "totalChange">,
): Fact | null {
  if (whole.now.value === null) return null;
  return {
    key: "whole",
    label: say.total,
    figure: say.whole(whole.now),
    named: false,
    detail: say.changed(whole, totalChange, true) ?? "",
    tone: say.change(whole, true).tone,
    sign: null,
    parts: [],
  };
}

/** What of each one is written when there is little room. */
export interface Told {
  readonly label: boolean;
  readonly figure: boolean;
  readonly detail: boolean;
}

type Way = (fact: Fact) => Told;
/** The name of the part is the last thing that goes out: without it nobody knows who it is about. */
const WAYS: readonly Way[] = [
  () => ({ label: true, figure: true, detail: true }),
  // Its sign already says which way: the name of the part and how much are enough.
  ({ sign, detail }) => ({ label: sign === null || detail === "", figure: true, detail: true }),
  ({ sign, named }) => ({ label: true, figure: true, detail: sign !== null || !named }),
];
const LAST: readonly Way[] = [
  ({ named, detail }) => ({ label: true, figure: !named || detail === "", detail: true }),
  // Right after the title, the figure of the whole is understood by itself.
  ({ key }) => ({ label: key !== "whole", figure: true, detail: key !== "whole" }),
];

/** The ones that fit in a line, and how: what does not fit in any way is not said. */
export function fitFacts(
  facts: readonly Fact[],
  room: number,
  widthOf: (fact: Fact, told: Told) => number,
  air: number,
): readonly (Fact & { readonly told: Told })[] {
  for (const ways of [WAYS, LAST]) {
    for (let count = facts.length; count > 0; count -= 1) {
      const some = facts.slice(0, count);
      for (const way of ways) {
        const told = some.map((fact) => ({ ...fact, told: way(fact) }));
        const width = told.reduce((sum, fact) => sum + widthOf(fact, fact.told), air * (count - 1));
        if (width <= room) return told;
      }
    }
  }
  return [];
}
