/** The page of `on-screen.test.ts`: a chart as the app creates it, and what its canvas has on it. */
import { chartTheme, factoryTheme } from "@mixto/core";
import { createChart } from "../create";
import { MARKED } from "./marked-values";

const element = document.createElement("div");
element.style.width = "400px";
element.style.height = "200px";
document.body.append(element);

const chart = createChart(element, {
  theme: chartTheme(factoryTheme, "light"),
  option: {
    xAxis: { type: "category", data: ["a", "b", "c", "d"] },
    yAxis: { type: "value" },
    series: [{ type: "line", data: [3, 1, 4, 2] }],
  },
  values: MARKED,
  language: "es",
  motion: false,
});

const canvases = () => [...element.querySelectorAll("canvas")];
let visible: DocumentVisibilityState = "visible";
Object.defineProperty(document, "visibilityState", { get: () => visible });

export interface OnScreen {
  /** What is on them, pixel by pixel. */
  drawn(): string;
  widths(): number[];
  /** What a browser does with a canvas nobody is looking at: it lets go of what was drawn. */
  lose(): void;
  turn(state: DocumentVisibilityState): void;
  restore(): void;
  dispose(): void;
}
const page: OnScreen = {
  drawn: () =>
    canvases()
      .map((canvas) => canvas.toDataURL())
      .join(),
  widths: () => canvases().map((canvas) => canvas.width),
  lose: () => {
    for (const canvas of canvases()) {
      const pen = canvas.getContext("2d");
      pen?.save();
      pen?.resetTransform();
      pen?.clearRect(0, 0, canvas.width, canvas.height);
      pen?.restore();
    }
  },
  turn: (state) => {
    visible = state;
    document.dispatchEvent(new Event("visibilitychange"));
  },
  restore: () => {
    for (const canvas of canvases()) canvas.dispatchEvent(new Event("contextrestored"));
  },
  dispose: () => chart.dispose(),
};
Reflect.set(window, "__screen", page);
