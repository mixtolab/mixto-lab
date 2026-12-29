import { readFileSync } from "node:fs";
import { checkWidgetContract } from "@mixto/widgets";
import { describe, expect, it } from "vitest";
import { widget } from "./index";

describe("filter-bar", () => {
  it("passes the widget contract suite", async () => {
    const frozen = JSON.parse(
      readFileSync(new URL("../schemas/filter-bar.v1.json", import.meta.url), "utf8"),
    );
    const report = await checkWidgetContract(widget, {
      frozen: { 1: frozen },
      examples: { 1: { basic: { parts: { options: {} } } } },
    });
    expect(report).toEqual([]);
  });
});
