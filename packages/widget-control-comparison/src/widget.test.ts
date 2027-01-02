import { readFileSync } from "node:fs";
import { checkWidgetContract } from "@mixto/widgets";
import { describe, expect, it } from "vitest";
import { widget } from "./index";

const read = (version: number): unknown =>
  JSON.parse(
    readFileSync(
      new URL(`../schemas/control-comparison.v${version}.json`, import.meta.url),
      "utf8",
    ),
  );

describe("control-comparison", () => {
  it("pasa la suite del contrato de widget", async () => {
    const report = await checkWidgetContract(widget, {
      frozen: { 1: read(1), 2: read(2), 3: read(3) },
      examples: {
        1: {
          basic: {
            parts: {
              options: {},
              interactions: [{ on: "change", action: "set_variable", variable: "contra" }],
            },
            variables: { contra: { type: "comparison", label: "Comparar con", default: null } },
          },
          complete: {
            parts: {
              options: { choices: ["none", "previous_year"], showLabel: false },
              interactions: [{ on: "change", action: "set_variable", variable: "contra" }],
            },
            variables: {
              contra: {
                type: "comparison",
                label: "Comparar con",
                default: { kind: "previous_year" },
              },
            },
          },
        },
        2: {
          basic: {
            parts: {
              options: { look: "segments", switchTo: "previous_year" },
              interactions: [{ on: "change", action: "set_variable", variable: "contra" }],
            },
            variables: { contra: { type: "comparison", label: "Comparar con", default: null } },
          },
          switch: {
            parts: {
              options: { look: "switch" },
              interactions: [{ on: "change", action: "set_variable", variable: "contra" }],
            },
            variables: { contra: { type: "comparison", label: "Comparar", default: null } },
          },
          complete: {
            parts: {
              options: {
                choices: ["none", "previous_year"],
                showLabel: false,
                look: "segments",
                switchTo: "previous_year",
              },
              interactions: [{ on: "change", action: "set_variable", variable: "contra" }],
            },
            variables: {
              contra: {
                type: "comparison",
                label: "Comparar con",
                default: { kind: "previous_year" },
              },
            },
          },
        },
        3: {
          basic: {
            parts: {
              options: { look: "segments", switchTo: "previous_year" },
              interactions: [{ on: "change", action: "set_variable", variable: "contra" }],
            },
            variables: { contra: { type: "comparison", label: "Comparar con", default: null } },
          },
          switch: {
            parts: {
              options: { look: "switch" },
              interactions: [{ on: "change", action: "set_variable", variable: "contra" }],
            },
            variables: { contra: { type: "comparison", label: "Comparar", default: null } },
          },
          complete: {
            parts: {
              options: {
                look: "segments",
                offerNone: true,
                offerPreviousPeriod: false,
                offerPreviousYear: true,
                offerShift: false,
                showLabel: false,
                switchTo: "previous_year",
              },
              interactions: [{ on: "change", action: "set_variable", variable: "contra" }],
            },
            variables: {
              contra: {
                type: "comparison",
                label: "Comparar con",
                default: { kind: "previous_year" },
              },
            },
          },
          shift: {
            parts: {
              options: { offerShift: true, shiftAmount: 52, shiftUnit: "week" },
              interactions: [{ on: "change", action: "set_variable", variable: "contra" }],
            },
            variables: {
              contra: {
                type: "comparison",
                label: "Comparar con",
                default: { kind: "shift", amount: 52, unit: "week" },
              },
            },
          },
        },
      },
    });
    expect(report).toEqual([]);
  });

  it("offers the same as the list of a control built before, one by one (ADR 0413)", () => {
    const upgrade = (options: unknown) => widget.upgrades[2]?.({ options } as never)?.options;
    expect(upgrade({ choices: ["previous_year", "none"], look: "segments" })).toEqual({
      look: "segments",
      offerNone: true,
      offerPreviousPeriod: false,
      offerPreviousYear: true,
      offerShift: false,
    });
    // One that said nothing offered them all, and so does today's.
    expect(upgrade({ look: "switch" })).toEqual({ look: "switch" });
  });

  it("keeps the row of choices of a control built before", () => {
    const upgraded = widget.upgrades[1]?.({ options: { showLabel: false } } as never);
    expect(upgraded?.options).toEqual({
      look: "segments",
      switchTo: "previous_year",
      showLabel: false,
    });
  });
});
