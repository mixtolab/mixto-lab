/** What is said of what is pointed at: how much it moved, from where to where, and how much that is. */
import { type CardLine, PlotCard } from "@mixto/widgets-kit/plot-columns";
import type { BridgeOptions } from "./options";
import type { Path } from "./path";
import { type BridgeSayer, comparedOf, isStep, type Line } from "./say";

export function BridgeCard({
  line,
  path,
  say,
  chosen,
}: {
  line: Line;
  path: Path;
  say: BridgeSayer;
  chosen: BridgeOptions;
}) {
  const { t, of } = say;
  const figures = comparedOf(line);
  const own = isStep(line) ? null : line.one;
  const inside =
    own && path.steps.find((step) => step.kind === "cause" && step.part.key === own.of);
  const title = inside
    ? of.t("inPart", { name: say.name(line), part: say.name(inside) })
    : say.name(line);
  const change = path.compares && figures ? of.change(figures) : null;
  const moved = say.moved(line.delta);
  const gathered = isStep(line) && line.kind === "gathered" ? line : null;
  const isGone = isStep(line) && line.kind === "cause" && line.part.kind === "gone";
  const part = say.part(line);
  const lines: readonly CardLine[] = [
    {
      key: "moved",
      name: t(path.compares ? "change" : "step"),
      text:
        change?.percent == null || isGone
          ? moved
          : of.t("both", { amount: moved, percent: change.percent }),
      tone: change?.tone,
      strong: true,
    },
    ...(gathered && gathered.up > 0
      ? [{ key: "up", name: say.up, text: say.moved(gathered.up) }]
      : []),
    ...(gathered && gathered.down < 0
      ? [{ key: "down", name: say.down, text: say.moved(gathered.down) }]
      : []),
    ...(chosen.cardFigures && !path.compares
      ? [{ key: "goes", name: t("goes"), text: say.level(line.to) }]
      : []),
    ...(chosen.cardFigures && path.compares && figures && figures.before.value !== null
      ? [{ key: "before", name: of.before, text: say.level(figures.before.raw) }]
      : []),
    ...(chosen.cardFigures && path.compares && figures && figures.now.value !== null && !isGone
      ? [{ key: "now", name: of.now, text: say.level(figures.now.raw) }]
      : []),
    ...(chosen.cardShare && part !== ""
      ? [
          {
            key: "part",
            name: path.compares
              ? t(line.delta > 0 ? "ofUp" : "ofDown")
              : t(line.delta > 0 ? "ofAdds" : "ofTakes"),
            text: part,
          },
        ]
      : []),
  ];
  return <PlotCard title={title} lines={lines} outcome={null} note={null} />;
}
