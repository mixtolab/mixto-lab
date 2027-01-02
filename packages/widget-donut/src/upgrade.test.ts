/** A donut made before says the same as before, and nothing is added to it (ADR 0405). */
import { describe, expect, it } from "vitest";
import { widget } from "./index";
import { fromVersion1 } from "./upgrade";

const [before, now] = [widget.versions[1]?.options, widget.versions[2]?.options];
const upgraded = (options: Readonly<Record<string, unknown>>) =>
  now?.parse(fromVersion1(before?.parse(options) as Record<string, unknown>));

describe("a donut made before", () => {
  it("keeps its parts, each with its color, and what it said of each one", () => {
    expect(upgraded({})).toMatchObject({
      shape: "donut",
      paint: "many",
      strength: "full",
      says: "none",
      mark: "dot",
      facts: [],
      showTotal: true,
      totalLabel: "",
      showList: true,
      maxParts: 6,
      columns: [
        { says: "value", name: "" },
        { says: "share", name: "" },
      ],
    });
    const columns = (legendValues: string) =>
      (upgraded({ legendValues }) as { columns: { says: string }[] }).columns.map(
        ({ says }) => says,
      );
    expect(columns("value")).toEqual(["value"]);
    expect(columns("share")).toEqual(["share"]);
    expect(columns("none")).toEqual([]);
  });

  it("keeps what whoever made it chose", () => {
    const options = {
      shape: "pie",
      totalLabel: " Net sales ",
      showLegend: false,
      maxSlices: 12,
      format: "currency",
      decimals: 1,
      abbreviate: "always",
    };
    expect(upgraded(options)).toMatchObject({
      shape: "pie",
      // A pie never said it.
      showTotal: false,
      totalLabel: "Net sales",
      showList: false,
      maxParts: 12,
      format: "currency",
      decimals: 1,
      abbreviate: "always",
    });
  });
});
