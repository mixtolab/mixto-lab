/**
 * Draws one of the fixed options in a process of its own and writes the drawing, either with only
 * the modules `modulesOf` asks for or with all of them. The library cannot forget a module, so
 * what one option is missing only shows in a process where nothing else registered it.
 */
import { chartTheme, factoryTheme } from "@mixto/core";
import { registerAllModules } from "../all-modules";
import { loadModules, modulesOf } from "../modules";
import { openChart } from "../open";
import { SVG_SURFACE, svgOf } from "./draw";
import { FIXTURES } from "./fixtures";
import { MARKED } from "./marked-values";
import { VARIANTS } from "./variants";

export const OPTIONS = [...Object.entries(FIXTURES), ...VARIANTS];

const [index, mode] = process.argv.slice(2);
if (mode !== undefined) {
  const [, option] = OPTIONS[Number(index)] ?? [];
  if (!option) throw new Error(`no option ${index}`);
  if (mode === "all") registerAllModules();
  else await loadModules(modulesOf(option));
  const { chart } = openChart(
    null,
    {
      theme: chartTheme(factoryTheme, "light"),
      option,
      language: "en",
      values: MARKED,
      motion: false,
    },
    SVG_SURFACE,
  );
  process.stdout.write(svgOf(chart));
  chart.dispose();
}
