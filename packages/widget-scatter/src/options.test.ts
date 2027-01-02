import { describe, expect, it } from "vitest";
import { widget } from "./index";
import { DEFAULT_OPTIONS, readOptions } from "./options";

const schema = widget.versions[2]?.options;

describe("las opciones de la dispersión", () => {
  it("la lectura del navegador da lo mismo que el esquema, con sus valores de fábrica", () => {
    expect(schema).toBeDefined();
    for (const given of [
      {},
      { normal: "center", whose: "group", band: "narrow", least: 5, normalColor: "low" },
      { shape: "curve", showLine: false, showStems: false, labels: "name", maxLabels: 60 },
      { normal: "corners", xLine: "median", yLine: "value", yValue: 0.25, xValue: -3 },
      { topRight: "Estrellas", topLeft: " Promesas ", bottomLeft: "Dudas", bottomRight: "Vacas" },
      { showCounts: false, star: "bottomLeft", starColor: "chart6", underColor: "low" },
      { facts: [], list: "none", showSearch: false, groups: "none" },
      { facts: [{ says: "slope" }, { says: "count", name: "Sedes", detail: false }, {}] },
      { groupFigures: [{ says: "gap", name: "Brecha" }, {}], groupOrder: "given", showAll: false },
      { list: "under", showBoth: false, showRanks: false, pointsName: "Sedes", size: "large" },
      { xName: "Visitas", yName: "Ventas", xScale: "times", yScale: "times", far: "stretch" },
      { xFormat: "percent", xDecimals: 0, xAbbreviate: "always", yFormat: "currency" },
      { yDecimals: 2, yAbbreviate: "never", showGrid: false, tint: "never" },
      { showCard: false, showUsual: false, showPlace: false, showExpected: false },
      { maxPoints: 5000, maxGroups: 12, least: 500 },
      { maxPoints: 10, maxGroups: 2, maxLabels: 1 },
    ]) {
      expect(readOptions(given)).toEqual(schema?.parse(given));
    }
    expect(readOptions({})).toEqual(DEFAULT_OPTIONS);
  });

  it("lo que no es de la lista cae al valor de fábrica y el esquema lo rechaza", () => {
    const bad = {
      normal: "average",
      shape: "spline",
      whose: "mine",
      band: 2,
      least: 4,
      showLine: "si",
      normalColor: "#0000ff",
      xLine: "mode",
      yLine: 3,
      xValue: "10",
      yValue: Number.POSITIVE_INFINITY,
      topRight: "x".repeat(31),
      topLeft: false,
      bottomLeft: 4,
      bottomRight: ["Vacas"],
      showCounts: "si",
      star: "middle",
      starColor: "red",
      labels: "figure",
      maxLabels: 61,
      showStems: 1,
      overColor: null,
      underColor: "auto",
      facts: "out",
      list: "left",
      showBoth: "no",
      showRanks: {},
      showSearch: 0,
      pointsName: "x".repeat(41),
      size: 12,
      maxPoints: 5001,
      tint: true,
      groups: "legend",
      groupFigures: { says: "out" },
      groupOrder: "name",
      showAll: null,
      maxGroups: 1,
      xName: 7,
      yName: "x".repeat(41),
      xScale: "log",
      yScale: false,
      far: "hide",
      showGrid: "yes",
      xFormat: "bytes",
      xDecimals: 11,
      xAbbreviate: "no",
      yFormat: 3,
      yDecimals: 0.5,
      yAbbreviate: true,
      showCard: null,
      showUsual: 1,
      showPlace: "no",
      showExpected: [],
    };
    expect(Object.keys(bad).sort()).toEqual(Object.keys(DEFAULT_OPTIONS).sort());
    expect(readOptions(bad)).toEqual(DEFAULT_OPTIONS);
    expect(readOptions(null)).toEqual(DEFAULT_OPTIONS);
    for (const [key, value] of Object.entries(bad)) {
      expect(schema?.safeParse({ [key]: value }).success, key).toBe(false);
    }
  });

  it("de una lista se cae solo lo que no se conoce", () => {
    const facts = [{ says: "most" }, { says: "average" }, null, { says: "count" }];
    expect(readOptions({ facts }).facts.map(({ says }) => says)).toEqual(["most", "count"]);
  });
});
