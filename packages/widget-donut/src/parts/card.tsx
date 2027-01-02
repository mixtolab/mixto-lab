/** What is said of what is pointed at: its two figures, and what comes out of comparing them. */
import { type CardLine, PlotCard } from "@mixto/widgets-kit/plot-columns";
import type { PartsOptions } from "./options";
import { changeOf, type Inner, type Part, type Reading } from "./reading";
import type { Compared, Sayer } from "./say";

export type Pointed =
  | { readonly kind: "part"; readonly part: Part }
  | { readonly kind: "inner"; readonly inner: Inner; readonly part: Part | undefined }
  | { readonly kind: "whole" };

/** Under this, what moved the whole is a share of almost nothing. */
const MOVED = 0.02;

export function PartCard({
  pointed,
  reading,
  say,
  chosen,
}: {
  pointed: Pointed;
  reading: Reading;
  say: Sayer;
  chosen: PartsOptions;
}) {
  const { t } = say;
  const { whole, adds, shares, compares } = reading;
  const isWhole = pointed.kind === "whole";
  const one: Compared = isWhole ? whole : pointed.kind === "inner" ? pointed.inner : pointed.part;
  const write = isWhole ? say.whole : say.value;
  const amount = changeOf(one);
  const { amount: said, percent, tone } = say.change(one, isWhole);
  const move = amount === null || amount === 0 ? "same" : amount > 0 ? "rose" : "fell";
  /** Which way is already said in words. */
  const bare = (text: string) => text.replace(/^[+\-−]\s?/, "");
  const share = say.shareOf(one);
  const was = say.shareOf(one, "before");
  const moved = changeOf(whole);
  const ofMove =
    amount !== null &&
    moved !== null &&
    shares &&
    amount * moved > 0 &&
    Math.abs(moved) > MOVED * Math.abs(whole.before.value ?? 0)
      ? amount / moved
      : null;
  const line = (key: string, name: string, text: string, more: Partial<CardLine> = {}) =>
    [{ key, name, text, ...more }] as const;
  const inPart = pointed.kind === "inner" && adds ? pointed.part : undefined;
  const ofPart =
    inPart && (inPart.now.value ?? 0) > 0 ? (one.now.value ?? 0) / (inPart.now.value ?? 1) : null;
  const lines: CardLine[] = [
    ...(one.now.value === null ? [] : line("now", say.now, write(one.now), { strong: true })),
    ...(chosen.cardBefore && one.before.value !== null
      ? line("before", say.before, write(one.before))
      : []),
    ...(chosen.cardChange && compares && said !== null
      ? line(
          "change",
          t(move),
          percent === null ? bare(said) : t("both", { amount: bare(said), percent: bare(percent) }),
          { tone },
        )
      : []),
    ...(chosen.cardShare && share !== null && !isWhole
      ? line(
          "share",
          say.head("share"),
          was === null
            ? say.share(share)
            : t("was", { share: say.share(share), before: say.share(was) }),
        )
      : []),
    ...(chosen.cardShare && inPart && ofPart !== null
      ? line("part", t("ofPart", { name: say.name(inPart) }), say.share(ofPart))
      : []),
    ...(chosen.cardPart && ofMove !== null && !isWhole
      ? line("moved", t((moved ?? 0) > 0 ? "ofRise" : "ofFall"), say.share(ofMove))
      : []),
    ...(!chosen.cardShare || adds || isWhole || one.now.value === null || whole.now.value === null
      ? []
      : [
          ...line("whole", say.total, say.whole(whole.now)),
          ...line(
            "apart",
            t(one.now.value < whole.now.value ? "underIt" : "overIt"),
            bare(say.apart(one.now)),
          ),
        ]),
    ...(isWhole ? line("parts", t("parts"), say.count(countOf(reading))) : []),
    ...(isWhole && reading.skipped > 0
      ? line("skipped", t("skipped"), say.count(reading.skipped))
      : []),
  ];
  const title = isWhole
    ? say.total
    : pointed.kind === "inner"
      ? pointed.part
        ? t("inPart", { name: say.inner(pointed.inner), part: say.name(pointed.part) })
        : say.inner(pointed.inner)
      : say.name(pointed.part);
  return <PlotCard title={title} lines={lines} outcome={null} note={null} />;
}

const countOf = ({ parts, below, rest }: Reading): number =>
  parts.length + below.length + (rest?.count ?? 0);
