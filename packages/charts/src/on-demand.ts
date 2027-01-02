/**
 * A chart that is drawn when the modules of its option are there (`modules.ts`, ADR 0350). The
 * handle is delivered at once: what arrives while loading is applied on drawing.
 *
 * The library hands a chart the stages there are when it is created, so one that later asks for a
 * module it did not have is made again. Until that module arrives, the previous drawing stays.
 */
import { type ChartModule, loadModules, modulesOf, registeredModules } from "./modules";
import type { ChartHandle, ChartSettings } from "./open";
import { checkChartOption } from "./option";

export function chartAfterModules(
  settings: ChartSettings,
  open: (settings: ChartSettings) => ChartHandle,
  load: (modules: readonly ChartModule[]) => Promise<void> = loadModules,
  registered: () => ReadonlySet<ChartModule> = registeredModules,
  /** Whether what was opened was made for another screen: it is made again (`on-screen.ts`). */
  outdated: () => boolean = () => false,
): ChartHandle {
  let latest = settings;
  let chart: ChartHandle | null = null;
  /** The modules `chart` was created with. */
  let known: ReadonlySet<ChartModule> = new Set();
  let disposed = false;
  /** While something loads, the drawing is left as it is; on arriving it takes the latest. */
  let loading = false;

  const serves = (have: ReadonlySet<ChartModule>) =>
    modulesOf(latest.option).every((module) => have.has(module));

  /** The chart, if it is that of the latest data: a previous drawing has another scale. */
  const current = () => (serves(known) ? chart : null);

  const paint = () => {
    // A chart made again only changes its data: it does not come in a second time.
    const motion = chart && typeof latest.motion === "object" ? true : latest.motion;
    chart?.dispose();
    known = registered();
    chart = open({ ...latest, motion });
  };
  const obtain = () => {
    if (loading) return;
    const missing = modulesOf(latest.option).filter((module) => !registered().has(module));
    if (missing.length === 0) {
      paint();
      return;
    }
    loading = true;
    load(missing).then(
      () => {
        loading = false;
        // The option may have changed meanwhile and ask for something else.
        if (!disposed) obtain();
      },
      // Without its file there is no drawing, and nothing else to do with it: the previous one, if
      // any, stays, and the next change of data asks again.
      (error: unknown) => {
        loading = false;
        console.error(error);
      },
    );
  };
  obtain();

  return {
    setOption(option) {
      checkChartOption(option);
      latest = { ...latest, option };
      if (chart && serves(known)) chart.setOption(option);
      else obtain();
    },
    setTheme(theme) {
      latest = { ...latest, theme };
      chart?.setTheme(theme);
    },
    resize: () => chart?.resize(),
    repaint() {
      if (chart && serves(known) && outdated()) paint();
      else chart?.repaint();
    },
    point: (index) => chart?.point(index),
    heightOf: (value) => current()?.heightOf(value) ?? null,
    valueAt: (height) => current()?.valueAt(height) ?? null,
    dispose() {
      disposed = true;
      chart?.dispose();
      chart = null;
    },
  };
}
