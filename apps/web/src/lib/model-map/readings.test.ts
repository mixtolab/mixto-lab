import { type DataModel, emptyDataModel } from "@mixto/core/data-model";
import { describe, expect, it, vi } from "vitest";
import type { Asked } from "./questions";
import { createReadings, halved, keyOf, type Preview, type PreviewRequest } from "./readings";

const ID = "00000000-0000-4000-8000-000000000001";
const MODEL: DataModel = {
  ...emptyDataModel(),
  tables: { loans: { datasetId: ID, kind: "rows" } },
  measures: {
    out: { table: "loans", value: { kind: "aggregate", agg: "sum", column: "days" } },
    late: { table: "loans", value: { kind: "aggregate", agg: "sum", column: "gone" } },
  },
};
const asked = (measures: readonly string[], document = MODEL): Asked => ({
  document,
  question: { measures },
});
const ANSWER = { columns: [], rows: [[1]] } as unknown as Extract<
  Awaited<ReturnType<Preview>>,
  { ok: true }
>["value"];
const ok = { ok: true as const, value: ANSWER };
const no = (reason: string | null, code = "validation_failed") => ({
  ok: false as const,
  status: 400,
  code,
  reason,
});
/** Lets go what is waiting. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("what is asked", () => {
  it("is the same with other names, and another with another calculation", () => {
    const named = {
      ...MODEL,
      measures: { ...MODEL.measures, out: { ...MODEL.measures.out, label: "Days out" } },
    } as DataModel;
    expect(keyOf(asked(["out"], named))).toBe(keyOf(asked(["out"])));
    expect(keyOf(asked(["late"]))).not.toBe(keyOf(asked(["out"])));
  });
});

describe("the readings of the screen", () => {
  it("asks once for what two parts want, and never lets a source charge on its own", async () => {
    const preview = vi.fn<Preview>(async () => ok);
    const readings = createReadings(preview);
    readings.want("map", [asked(["out"])]);
    readings.want("test", [asked(["out"])]);
    await settle();
    expect(preview).toHaveBeenCalledTimes(1);
    expect(preview.mock.calls[0]?.[0].unasked).toBe(true);
    expect(readings.found().get(keyOf(asked(["out"])))).toMatchObject({ kind: "ready" });
  });

  it("leaves what nobody wants anymore, and goes on with what another part still wants", async () => {
    const signals: AbortSignal[] = [];
    const readings = createReadings((_request, signal) => {
      signals.push(signal);
      return new Promise(() => {});
    });
    readings.want("map", [asked(["out"])]);
    readings.want("test", [asked(["out"]), asked(["late"])]);
    readings.want("test", []);
    expect(signals.map((signal) => signal.aborted)).toEqual([false, true]);
    readings.stop();
    expect(signals.every((signal) => signal.aborted)).toBe(true);
  });

  it("reads what costs only when the person says so, with what they accepted", async () => {
    const sent: PreviewRequest[] = [];
    const ask = { estimatedBytesRead: 900 };
    const readings = createReadings(async (request) => {
      sent.push(request);
      if (request.unasked) return no("nothing_kept");
      return request.confirmRead ? ok : { ...no("read_confirmation"), confirm: ask as never };
    });
    const one = asked(["out"]);
    const kind = () => readings.found().get(keyOf(one))?.kind;
    readings.want("map", [one]);
    await settle();
    expect(kind()).toBe("unkept");
    readings.readNow(one);
    await settle();
    expect(kind()).toBe("confirm");
    readings.forget(one);
    expect(kind()).toBe("unkept");
    readings.readNow(one, { bytesRead: 900 });
    await settle();
    expect(kind()).toBe("ready");
    expect(sent.at(-1)?.confirmRead).toEqual({ bytesRead: 900 });
  });

  it("answers what is right of a model with something wrong, and says what is not", async () => {
    const problem = { path: "/measures/late/value/column", reason: "unknown_column", params: {} };
    const readings = createReadings(async ({ document }) =>
      document.measures.late === undefined
        ? ok
        : { ...no("invalid_model"), problems: [problem] as never },
    );
    const both = asked(["out", "late"]);
    readings.want("map", [both]);
    await settle();
    expect(readings.found().get(keyOf(both))).toMatchObject({ kind: "ready", problems: [problem] });
    const wrong = asked(["late"]);
    readings.want("map", [wrong]);
    await settle();
    expect(readings.found().get(keyOf(wrong))).toMatchObject({
      kind: "failed",
      problems: [problem],
    });
  });
});

describe("several measures that fail together", () => {
  it("are asked by halves, and without a network they are not", () => {
    const both = asked(["out", "late"]);
    const failed = (code: string) =>
      new Map([[keyOf(both), { kind: "failed" as const, code, reason: null, problems: [] }]]);
    expect(halved([both], failed("query_failed")).map((one) => one.question.measures)).toEqual([
      ["out"],
      ["late"],
    ]);
    expect(halved([both], failed("network"))).toEqual([both]);
    expect(halved([both], new Map())).toEqual([both]);
  });
});
