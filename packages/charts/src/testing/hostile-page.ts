/**
 * La página de `hostile-text-browser.test.ts`: en un navegador de verdad, la capa dibuja en lienzo
 * cada caso de `hostile-text.ts` y anota lo que pasó en `window.__hostile`. El lienzo mide cada
 * texto con el navegador, que es donde la librería guardaba el ancho bajo el texto como clave.
 */
import { chartTheme, factoryTheme } from "@mixto/core";
import { openChart } from "../chart";
import type { ChartOption } from "../option";
import { globalsSnapshot, hostileCases } from "./hostile-text";
import { MARKED } from "./marked-values";

export interface HostileReport {
  cases: number;
  problems: string[];
  /** Los textos que el lienzo pintó, de todos los casos. */
  painted: string[];
}

const painted = new Set<string>();
const fillText = CanvasRenderingContext2D.prototype.fillText;
CanvasRenderingContext2D.prototype.fillText = function (text, ...rest) {
  painted.add(String(text));
  return fillText.call(this, text, ...rest);
};

const theme = chartTheme(factoryTheme, "light");
const element = document.createElement("div");
element.style.width = "640px";
element.style.height = "420px";
document.body.append(element);

function draw(option: ChartOption): void {
  const settings = { theme, option, values: MARKED, language: "es", motion: false } as const;
  const { chart } = openChart(element, settings, { renderer: "canvas" });
  try {
    chart.dispatchAction({ type: "highlight", seriesIndex: 0, dataIndex: 0 });
    chart.dispatchAction({ type: "showTip", seriesIndex: 0, dataIndex: 0 });
    chart.getZr().flush();
  } finally {
    chart.dispose();
  }
}

const clean = globalsSnapshot();
const problems: string[] = [];
const cases = hostileCases();
for (const one of cases) {
  try {
    draw(one.hostile);
  } catch (error) {
    problems.push(`${one.label}: ${String(error)}`);
  }
  if (globalsSnapshot() !== clean) {
    problems.push(`${one.label}: cambió un objeto global`);
    break;
  }
}
const report: HostileReport = { cases: cases.length, problems, painted: [...painted] };
Reflect.set(window, "__hostile", report);
