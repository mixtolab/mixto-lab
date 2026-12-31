import { describe, expect, it } from "vitest";
import { type AxesAsked, withAxes } from "./axes";

const NONE: AxesAsked = {
  horizontal: false,
  valueTitle: "",
  showCategories: true,
  categoryTitle: "",
  gridLines: true,
};
const names = { type: "category", data: ["a", "b"] };
const values = { type: "value", scale: true };

describe("what is said of the axes", () => {
  it("changes nothing if nothing was said", () => {
    const option = { xAxis: names, yAxis: values, series: [] };
    expect(withAxes(option, NONE)).toEqual(option);
  });

  it("goes on the axis it is of, also with the bars sideways", () => {
    const asked = { ...NONE, valueTitle: "Trips", categoryTitle: "Zone" };
    const upright = withAxes({ xAxis: names, yAxis: values, series: [] }, asked);
    expect(upright.xAxis).toEqual({ ...names, name: "Zone", nameLocation: "middle" });
    expect(upright.yAxis).toEqual({ ...values, name: "Trips", nameLocation: "middle" });
    const lying = withAxes(
      { xAxis: values, yAxis: names, series: [] },
      { ...asked, horizontal: true },
    );
    expect(lying.yAxis).toMatchObject({ name: "Zone" });
    expect(lying.xAxis).toMatchObject({ name: "Trips" });
  });

  it("takes away the names and the lines behind, and keeps the axis", () => {
    const bare = withAxes(
      { xAxis: names, yAxis: values, series: [] },
      { ...NONE, showCategories: false, gridLines: false },
    );
    expect(bare.xAxis).toMatchObject({ data: ["a", "b"], axisLabel: { show: false } });
    expect(bare.yAxis).toEqual({ ...values, splitLine: { show: false } });
  });

  it("with two value axes, it is of the first", () => {
    const second = { type: "value", splitLine: { show: false } };
    const both = withAxes(
      { xAxis: names, yAxis: [values, second], series: [] },
      { ...NONE, valueTitle: "Trips" },
    );
    expect(both.yAxis).toEqual([{ ...values, name: "Trips", nameLocation: "middle" }, second]);
  });
});
