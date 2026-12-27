import { chartTheme, factoryTheme } from "@mixto/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openChart } from "./chart";
import { toHex } from "./color";
import { sameOption, snapshot } from "./same-option";
import { painted, picture, rgbOf, SVG_SURFACE, svgOf, withTooltip } from "./testing/draw";
import { FIXTURES } from "./testing/fixtures";
import { MARKED } from "./testing/marked-values";

let restore: () => void;
beforeAll(() => {
  restore = withTooltip();
});
afterAll(() => restore());

const theme = chartTheme(factoryTheme, "dark");
const notice = String(rgbOf(toHex(theme.tooltip.background)));
const background = String(rgbOf(toHex(theme.background)));
/** La misma opción armada de nuevo, como al pedir la pantalla otra vez. */
const again = () => structuredClone(FIXTURES.bar);
const noticeCount = (svg: string) => svg.split(`fill="${toHex(theme.tooltip.background)}"`).length;

function withOpenNotice() {
  const settings = {
    theme,
    option: again(),
    values: MARKED,
    language: "es",
    motion: false,
  } as const;
  const opened = openChart(null, settings, SVG_SURFACE);
  opened.chart.dispatchAction({ type: "showTip", seriesIndex: 0, dataIndex: 1 });
  const shown = svgOf(opened.chart);
  return { ...opened, option: settings.option, shown };
}

describe("dar de nuevo los mismos datos", () => {
  it("deja el aviso abierto", () => {
    // El aviso tiene un color que en reposo no está.
    expect(notice).not.toBe(background);
    const { chart, handle, shown } = withOpenNotice();
    expect(painted(shown).colors).toContain(notice);
    handle.setOption(again());
    expect(picture(svgOf(chart))).toBe(picture(shown));
    expect(noticeCount(svgOf(chart))).toBe(noticeCount(shown));
    handle.dispose();
  });

  it("con un dato distinto, redibuja", () => {
    const { chart, handle, shown } = withOpenNotice();
    const changed = { ...again(), xAxis: { type: "category", data: ["a", "b", "c", "d", "Seis"] } };
    handle.setOption(changed);
    expect(svgOf(chart)).toContain(">Seis<");
    expect(shown).not.toContain(">Seis<");
    handle.dispose();
  });

  it("también si se cambió por dentro el mismo objeto", () => {
    const { chart, handle, option } = withOpenNotice();
    (option.xAxis as { data: string[] }).data = ["a", "b", "c", "d", "Seis"];
    handle.setOption(option);
    expect(svgOf(chart)).toContain(">Seis<");
    handle.dispose();
  });
});

describe("cuándo dos opciones dicen lo mismo", () => {
  const format = () => "";
  const base = { a: [1, { b: "x" }], f: format, n: null, nan: Number.NaN };

  it("una copia dice lo mismo", () => {
    expect(sameOption(snapshot(base), base)).toBe(true);
  });

  it.each([
    ["un valor", { ...base, a: [1, { b: "y" }] }],
    ["el largo de una lista", { ...base, a: [1] }],
    ["una clave de más", { ...base, extra: undefined }],
    ["una clave por otra", { a: base.a, f: format, n: null, otra: Number.NaN }],
    ["una función nueva", { ...base, f: () => "" }],
    ["una lista por un objeto", { ...base, a: { 0: 1, 1: { b: "x" } } }],
    ["una fecha", { ...base, n: new Date(0) }],
  ])("cambia con %s", (_, other) => {
    expect(sameOption(snapshot(base), other)).toBe(false);
  });
});
