/** A treemap made before says the same as before, and nothing is added to it (ADR 0442). */
import { textOf } from "@mixto/widgets-kit/parts/testing";
import { describe, expect, it } from "vitest";
import { widget } from "./index";
import { drawn, GENRES, LIBRARIES } from "./testing";
import { fromVersion1 } from "./upgrade";

const [before, now] = [widget.versions[1]?.options, widget.versions[2]?.options];
const upgraded = (options: Readonly<Record<string, unknown>>) =>
  now?.parse(fromVersion1(before?.parse(options) as Record<string, unknown>));

describe("the treemap made before", () => {
  it("keeps its colors and what it said, and says nothing else", () => {
    expect(upgraded({})).toMatchObject({
      figures: [{ says: "value" }],
      titles: [],
      maxParts: 30,
      gather: false,
      says: "none",
      strength: "full",
      paint: "many",
      showTotal: false,
      facts: [],
    });
    const html = drawn(LIBRARIES, [900, 400], upgraded({}));
    expect(textOf(html)).toMatch(/^Central 5,000 Harbor 2,600 Riverside 1,400 Hill 700/);
    expect(html).not.toMatch(/data-stretch="(added|lost)"/);
    expect(textOf(drawn(GENRES, [900, 400], upgraded({})))).toMatch(/^Central Harbor Hill Novel/);
  });

  it("keeps what whoever made it chose", () => {
    expect(
      upgraded({
        labels: "share",
        maxItems: 12,
        format: "currency",
        decimals: 1,
        abbreviate: "always",
      }),
    ).toMatchObject({
      figures: [{ says: "share" }],
      maxParts: 12,
      format: "currency",
      decimals: 1,
      abbreviate: "always",
    });
    expect(upgraded({ labels: "name" })).toMatchObject({ figures: [] });
  });
});
