/**
 * The controller of the page that is being edited (ADR 0329): it asks again only for what changed,
 * and a widget keeps what it shows while its new data arrive.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DataWidget } from "@/lib/viewer/data-controller";
import type { DataFailure } from "@/lib/viewer/data-source";
import type { PageDataState } from "@/lib/viewer/data-state";
import type { WidgetDataPart } from "@/lib/viewer/protocol";
import { editingController } from "./editing-controller";

describe("while a page is being edited (ADR 0329)", () => {
  const widget = (asks: string): DataWidget => ({ id: "sales", uses: [], asks });
  const part = (cell: string): WidgetDataPart => ({
    widget: "sales",
    status: "ok",
    data: {
      main: {
        columns: [],
        rows: [[cell]],
        slots: {},
        truncated: false,
        restRow: null,
        rowsBeforeLimit: 1,
      },
      extra: {},
    },
  });
  const settle = () => vi.advanceTimersByTimeAsync(0);

  function editing() {
    const calls: { part: (one: WidgetDataPart) => void; end: (why: DataFailure | null) => void }[] =
      [];
    let state: PageDataState = {};
    const controller = editingController({
      load: (_request, onPart, signal) =>
        new Promise((resolve) => {
          signal.addEventListener("abort", () => resolve(null));
          calls.push({ part: onPart, end: resolve });
        }),
    })({
      versionId: "v",
      variables: {},
      onChange: (next) => {
        state = next;
      },
    });
    const shown = () => {
      const one = state.sales;
      return one?.kind === "ready" ? one.data.main.rows[0]?.[0] : one?.kind;
    };
    return { controller, calls, shown };
  }

  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("asks again only for the widget that asks for something else", () => {
    const { controller, calls } = editing();
    controller.update({}, [widget("a")]);
    controller.update({}, [widget("a")]);
    expect(calls).toHaveLength(1);
    controller.update({}, [widget("b")]);
    expect(calls).toHaveLength(2);
  });

  it("keeps what is seen while the answer is quick, and says it is loading if it is not", async () => {
    const { controller, calls, shown } = editing();
    controller.update({}, [widget("a")]);
    // There is nothing to keep yet.
    expect(shown()).toBe("loading");
    calls[0]?.part(part("one"));
    calls[0]?.end(null);
    await settle();
    controller.update({}, [widget("b")]);
    expect(shown()).toBe("one");
    await vi.advanceTimersByTimeAsync(399);
    expect(shown()).toBe("one");
    await vi.advanceTimersByTimeAsync(1);
    expect(shown()).toBe("loading");
    calls[1]?.part(part("two"));
    expect(shown()).toBe("two");
  });

  it("does not leave the earlier data as if they were the new ones when the answer fails", async () => {
    const { controller, calls, shown } = editing();
    controller.update({}, [widget("a")]);
    calls[0]?.part(part("one"));
    calls[0]?.end(null);
    await settle();
    controller.update({}, [widget("b")]);
    calls[1]?.end("network");
    await settle();
    expect(shown()).toBe("error");
    // And the wait that was running does not come back later.
    await vi.advanceTimersByTimeAsync(1000);
    expect(shown()).toBe("error");
  });

  it("an answer replaced by another one does not bring back its own wait", async () => {
    const { controller, calls, shown } = editing();
    controller.update({}, [widget("a")]);
    calls[0]?.part(part("one"));
    calls[0]?.end(null);
    await settle();
    controller.update({}, [widget("b")]);
    await vi.advanceTimersByTimeAsync(300);
    controller.update({}, [widget("c")]);
    await vi.advanceTimersByTimeAsync(300);
    expect(shown()).toBe("one");
    calls[2]?.part(part("three"));
    calls[2]?.end(null);
    await vi.advanceTimersByTimeAsync(1000);
    expect(shown()).toBe("three");
  });
});
