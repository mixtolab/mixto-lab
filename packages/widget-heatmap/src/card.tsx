import { type CardLine, PlotCard } from "@mixto/widgets-kit/plot-columns";
import type { Spot } from "./layout";
import type { HeatmapOptions } from "./options";
import type { Cell, Line, Reading } from "./read";
import type { Sayer } from "./say";

/** What is said of the place pointed at: its value, and what it is compared with. */
export function SpotCard({
  spot,
  reading,
  say,
  chosen: { showUsual, showShare, showEnds },
}: {
  spot: Spot;
  reading: Reading;
  say: Sayer;
  chosen: Pick<HeatmapOptions, "showUsual" | "showShare" | "showEnds">;
}) {
  const { t } = say;
  const { x, y } = spot;
  const [column, row] = [
    x === null ? undefined : reading.columns[x],
    y === null ? undefined : reading.rows[y],
  ];
  const adds = reading.kind === "total";
  if (x !== null && y !== null) {
    const found = reading.at(x, y);
    const title = say.where({ x, y });
    if (!found) return <PlotCard title={title} lines={[]} outcome={null} note={t("noValue")} />;
    const against = (key: string, line: Line | undefined, name: string | undefined) => {
      const usual = adds ? line?.usual : line?.figure;
      // With a single one in its row, it would be compared with itself.
      if (!showUsual || !line || usual == null || line.low === line.high) return [];
      return [
        {
          key,
          name: t("usual", { kind: adds ? "average" : reading.kind, name: name ?? "" }),
          text: adds ? say.usual(usual) : say.sum(usual),
          moved: say.gap(found.value, usual),
        },
      ];
    };
    const lines: CardLine[] = [
      { key: "value", name: say.what, text: say.amount(found.value), strong: true },
      ...against("row", row, say.rows[y]),
      ...against("column", column, say.columns[x]),
    ];
    return <PlotCard title={title} lines={lines} outcome={null} note={null} />;
  }
  const line = column ?? row;
  if (!line) return null;
  const other = (cell: Cell) => (x === null ? say.columns[cell.x] : say.rows[cell.y]) ?? "";
  const end = (key: "high" | "low", cell: Cell | null) =>
    showEnds && cell
      ? [{ key, name: t(`${key}Of`, { name: other(cell) }), text: say.amount(cell.value) }]
      : [];
  const { figure, high, low } = line;
  const lines: CardLine[] = [
    ...(figure === null
      ? []
      : [{ key: "figure", name: say.figure, text: say.sum(figure), strong: true }]),
    ...(showShare && adds && figure !== null && reading.whole
      ? [{ key: "share", name: t("share"), text: say.share(figure / reading.whole) }]
      : []),
    ...end("high", high),
    ...(low === high ? [] : end("low", low)),
  ];
  const title = (x === null ? say.rows[y ?? 0] : say.columns[x]) ?? "";
  return <PlotCard title={title} lines={lines} outcome={null} note={null} />;
}
