/**
 * The data controller of the page that is being edited (ADR 0329): that of a published page, which
 * asks the editor's source, asks again for a widget that asks for something else, and in which a
 * widget keeps what it shows while its new data arrive. It is here, and not in the controller, so
 * that the viewer of a published page does not download it.
 */
import {
  createDataController,
  type DataController,
  type DataControllerOptions,
  type DataWidget,
} from "@/lib/viewer/data-controller";
import type { WidgetDataSource } from "@/lib/viewer/data-source";
import type { PageDataState } from "@/lib/viewer/data-state";

/**
 * How long it is kept. While editing, most answers come sooner than that, and a chart that goes away
 * and comes back with each change does not let one see what changed. Past it, it says it is loading,
 * as always.
 */
const QUIET_MS = 400;

/** What a widget asks for counts as one more thing its data depend on. */
const asking = (widget: DataWidget): DataWidget =>
  widget.asks === undefined ? widget : { ...widget, uses: [...widget.uses, widget.asks] };

export const editingController =
  (source: WidgetDataSource) =>
  (options: Omit<DataControllerOptions, "source">): DataController => {
    /** What the controller has, and what is seen: they differ while something is kept. */
    let latest: PageDataState = {};
    let shown: PageDataState = {};
    /** One wait for each widget that keeps what it had. */
    const waits = new Map<string, ReturnType<typeof setTimeout>>();

    const show = () => {
      const next = { ...latest };
      for (const id of waits.keys()) {
        const kept = shown[id];
        if (kept) next[id] = kept;
      }
      shown = next;
      options.onChange(shown);
    };
    const end = (id: string) => {
      clearTimeout(waits.get(id));
      waits.delete(id);
    };
    const wait = (id: string) => {
      end(id);
      waits.set(
        id,
        setTimeout(() => {
          waits.delete(id);
          show();
        }, QUIET_MS),
      );
    };

    const controller = createDataController({
      ...options,
      source: {
        load(request, onPart, signal) {
          // Each request starts the wait of what is being kept over again.
          for (const id of request.widgets) if (waits.has(id)) wait(id);
          return source.load(request, onPart, signal);
        },
      },
      onChange(next) {
        latest = next;
        for (const [id, state] of Object.entries(next)) {
          if (state.kind !== "loading") end(id);
          // Only drawn data is worth keeping: with nothing, or with an error, it says it is loading.
          else if (!waits.has(id) && shown[id]?.kind === "ready") wait(id);
        }
        show();
      },
    });
    return {
      ...controller,
      update: (variables, widgets) => controller.update(variables, widgets.map(asking)),
      stop() {
        for (const id of [...waits.keys()]) end(id);
        controller.stop();
      },
    };
  };
