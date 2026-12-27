/**
 * Las marcas de un eje de tiempo caen en la zona horaria del espacio, no en la del equipo que
 * dibuja (ADR 0169). Cada caso pide las mismas marcas en dos zonas lejanas entre sí: sea cual sea
 * la zona de la máquina que corre la prueba, al menos una de las dos no es la suya. Las
 * esperadas están escritas a mano. Los cambios de hora de las zonas de la prueba salen de
 * Node 24.22.3 (tzdata 2026e): `America/Santiago` pasa de -03 a -04 el 2026-04-05T03:00Z (el 4
 * de abril dura 25 horas) y de -04 a -03 el 2026-09-06T04:00Z (el 6 de septiembre no tiene
 * medianoche: de las 23:59 salta a las 01:00 y dura 23 horas). `Asia/Kolkata` está a +05:30.
 */
import { chartTheme, createFormatter, factoryTheme, GRANULARITIES, zoneClock } from "@mixto/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openChart } from "./chart";
import type { ChartOption } from "./option";
import { SVG_SURFACE, svgOf, withTooltip } from "./testing/draw";
import { timeTicks } from "./time-ticks";

let restore: () => void;
beforeAll(() => {
  restore = withTooltip();
});
afterAll(() => restore());

const theme = chartTheme(factoryTheme, "light");
const MONDAY = 1;
const SUNDAY = 7;

function valuesIn(timeZone: string | undefined, weekStart = MONDAY) {
  return {
    format: createFormatter({ locale: "es", timeZone }),
    reasonText: (reason: string) => `‹${reason}›`,
    weekStart,
  };
}

function lineOver(from: string, to: string, axis: object = {}, extra: object = {}): ChartOption {
  return {
    xAxis: { type: "time", ...axis },
    yAxis: { type: "value" },
    series: [
      {
        type: "line",
        data: [
          [from, 1],
          [to, 2],
        ],
      },
    ],
    ...extra,
  };
}

interface Tick {
  value: number;
  notNice?: boolean;
}

interface ScaleModel {
  getComponent(
    type: string,
    index: number,
  ): { axis: { scale: { getTicks(): Tick[]; getExtent(): number[] } } };
}

function open(option: ChartOption, timeZone: string | undefined, weekStart?: number) {
  const settings = {
    theme,
    option,
    values: valuesIn(timeZone, weekStart),
    language: "es",
    motion: false,
  } as const;
  const { chart, handle } = openChart(null, settings, SVG_SURFACE);
  const scale = () =>
    (chart as unknown as { getModel(): ScaleModel }).getModel().getComponent("xAxis", 0).axis.scale;
  /** Las marcas elegidas; los dos bordes del eje, cuando no caen en una, no cuentan. */
  const marks = () =>
    scale()
      .getTicks()
      .filter((tick) => !tick.notNice)
      .map((tick) => new Date(tick.value).toISOString().replace(":00.000Z", "Z"));
  return { chart, handle, scale, marks };
}

function marksOf(option: ChartOption, timeZone: string, weekStart?: number): string[] {
  const { handle, marks } = open(option, timeZone, weekStart);
  const found = marks();
  handle.dispose();
  return found;
}

interface Case {
  name: string;
  from: string;
  to: string;
  santiago: string[];
  kolkata: string[];
}

const BY_GRANULARITY: Record<(typeof GRANULARITIES)[number], Case[]> = {
  hour: [
    {
      name: "la noche en que no hay medianoche",
      from: "2026-09-06T01:00:00Z",
      to: "2026-09-06T07:00:00Z",
      // 21:00, 22:00, 23:00, 01:00 (primer instante del 6), 02:00, 03:00 y 04:00.
      santiago: [
        "2026-09-06T01:00Z",
        "2026-09-06T02:00Z",
        "2026-09-06T03:00Z",
        "2026-09-06T04:00Z",
        "2026-09-06T05:00Z",
        "2026-09-06T06:00Z",
        "2026-09-06T07:00Z",
      ],
      // De 07:00 a 12:00, que en UTC caen a la media hora.
      kolkata: [
        "2026-09-06T01:30Z",
        "2026-09-06T02:30Z",
        "2026-09-06T03:30Z",
        "2026-09-06T04:30Z",
        "2026-09-06T05:30Z",
        "2026-09-06T06:30Z",
      ],
    },
    {
      name: "cada cuatro horas, el día sin medianoche también tiene su marca de comienzo",
      from: "2026-09-05T18:00:00Z",
      to: "2026-09-06T18:00:00Z",
      // 16:00 y 20:00 del 5; 01:00 (comienzo del 6), 04:00, 08:00 y 12:00.
      santiago: [
        "2026-09-05T20:00Z",
        "2026-09-06T00:00Z",
        "2026-09-06T04:00Z",
        "2026-09-06T07:00Z",
        "2026-09-06T11:00Z",
        "2026-09-06T15:00Z",
      ],
      kolkata: [
        "2026-09-05T18:30Z",
        "2026-09-05T22:30Z",
        "2026-09-06T02:30Z",
        "2026-09-06T06:30Z",
        "2026-09-06T10:30Z",
        "2026-09-06T14:30Z",
      ],
    },
    {
      name: "cada cuatro horas, con la hora que se repite",
      from: "2026-04-04T14:00:00Z",
      to: "2026-04-05T14:00:00Z",
      // 12:00, 16:00 y 20:00 del 4 (-03); 00:00, 04:00 y 08:00 del 5 (-04).
      santiago: [
        "2026-04-04T15:00Z",
        "2026-04-04T19:00Z",
        "2026-04-04T23:00Z",
        "2026-04-05T04:00Z",
        "2026-04-05T08:00Z",
        "2026-04-05T12:00Z",
      ],
      kolkata: [
        "2026-04-04T14:30Z",
        "2026-04-04T18:30Z",
        "2026-04-04T22:30Z",
        "2026-04-05T02:30Z",
        "2026-04-05T06:30Z",
        "2026-04-05T10:30Z",
      ],
    },
  ],
  day: [
    {
      name: "con el día de 23 horas y sin medianoche",
      from: "2026-09-03T00:00:00Z",
      to: "2026-09-09T12:00:00Z",
      santiago: [
        "2026-09-03T04:00Z",
        "2026-09-04T04:00Z",
        "2026-09-05T04:00Z",
        "2026-09-06T04:00Z",
        "2026-09-07T03:00Z",
        "2026-09-08T03:00Z",
        "2026-09-09T03:00Z",
      ],
      kolkata: [
        "2026-09-03T18:30Z",
        "2026-09-04T18:30Z",
        "2026-09-05T18:30Z",
        "2026-09-06T18:30Z",
        "2026-09-07T18:30Z",
        "2026-09-08T18:30Z",
      ],
    },
    {
      name: "con el día de 25 horas",
      from: "2026-04-02T00:00:00Z",
      to: "2026-04-08T00:00:00Z",
      santiago: [
        "2026-04-02T03:00Z",
        "2026-04-03T03:00Z",
        "2026-04-04T03:00Z",
        "2026-04-05T04:00Z",
        "2026-04-06T04:00Z",
        "2026-04-07T04:00Z",
      ],
      kolkata: [
        "2026-04-02T18:30Z",
        "2026-04-03T18:30Z",
        "2026-04-04T18:30Z",
        "2026-04-05T18:30Z",
        "2026-04-06T18:30Z",
        "2026-04-07T18:30Z",
      ],
    },
  ],
  week: [
    {
      name: "comienzos de semana a los dos lados del cambio de hora",
      from: "2026-08-20T00:00:00Z",
      to: "2026-10-01T00:00:00Z",
      // Lunes.
      santiago: [
        "2026-08-24T04:00Z",
        "2026-08-31T04:00Z",
        "2026-09-07T03:00Z",
        "2026-09-14T03:00Z",
        "2026-09-21T03:00Z",
        "2026-09-28T03:00Z",
      ],
      kolkata: [
        "2026-08-23T18:30Z",
        "2026-08-30T18:30Z",
        "2026-09-06T18:30Z",
        "2026-09-13T18:30Z",
        "2026-09-20T18:30Z",
        "2026-09-27T18:30Z",
      ],
    },
  ],
  month: [
    {
      name: "comienzos de mes a los dos lados del cambio de hora",
      from: "2026-01-01T00:00:00Z",
      to: "2026-07-02T00:00:00Z",
      santiago: [
        "2026-01-01T03:00Z",
        "2026-02-01T03:00Z",
        "2026-03-01T03:00Z",
        "2026-04-01T03:00Z",
        "2026-05-01T04:00Z",
        "2026-06-01T04:00Z",
        "2026-07-01T04:00Z",
      ],
      kolkata: [
        "2026-01-31T18:30Z",
        "2026-02-28T18:30Z",
        "2026-03-31T18:30Z",
        "2026-04-30T18:30Z",
        "2026-05-31T18:30Z",
        "2026-06-30T18:30Z",
      ],
    },
  ],
  quarter: [
    {
      name: "comienzos de trimestre",
      from: "2026-01-02T00:00:00Z",
      to: "2027-07-15T00:00:00Z",
      santiago: [
        "2026-04-01T03:00Z",
        "2026-07-01T04:00Z",
        "2026-10-01T03:00Z",
        "2027-01-01T03:00Z",
        "2027-04-01T03:00Z",
        "2027-07-01T04:00Z",
      ],
      kolkata: [
        "2026-03-31T18:30Z",
        "2026-06-30T18:30Z",
        "2026-09-30T18:30Z",
        "2026-12-31T18:30Z",
        "2027-03-31T18:30Z",
        "2027-06-30T18:30Z",
      ],
    },
  ],
  year: [
    {
      name: "comienzos de año",
      from: "2021-03-01T00:00:00Z",
      to: "2026-12-01T00:00:00Z",
      santiago: [
        "2022-01-01T03:00Z",
        "2023-01-01T03:00Z",
        "2024-01-01T03:00Z",
        "2025-01-01T03:00Z",
        "2026-01-01T03:00Z",
      ],
      kolkata: [
        "2021-12-31T18:30Z",
        "2022-12-31T18:30Z",
        "2023-12-31T18:30Z",
        "2024-12-31T18:30Z",
        "2025-12-31T18:30Z",
      ],
    },
  ],
};

describe("las marcas de un eje de tiempo caen en la zona del espacio", () => {
  for (const granularity of GRANULARITIES) {
    for (const one of BY_GRANULARITY[granularity]) {
      it(`${granularity}: ${one.name}`, () => {
        const option = lineOver(one.from, one.to);
        expect({
          santiago: marksOf(option, "America/Santiago"),
          kolkata: marksOf(option, "Asia/Kolkata"),
        }).toEqual({ santiago: one.santiago, kolkata: one.kolkata });
      });
    }
  }

  it("la semana empieza el día que dice la configuración", () => {
    const option = lineOver("2026-08-20T00:00:00Z", "2026-10-01T00:00:00Z");
    // Domingos: el 6 de septiembre empieza a las 01:00 de Santiago.
    expect(marksOf(option, "America/Santiago", SUNDAY)).toEqual([
      "2026-08-23T04:00Z",
      "2026-08-30T04:00Z",
      "2026-09-06T04:00Z",
      "2026-09-13T03:00Z",
      "2026-09-20T03:00Z",
      "2026-09-27T03:00Z",
    ]);
    expect(marksOf(option, "Asia/Kolkata", SUNDAY)[0]).toBe("2026-08-22T18:30Z");
  });

  it("un día que la zona se saltó entero no da dos marcas en el mismo instante", () => {
    // Samoa pasó del 29 de diciembre de 2011 al 31, a las 2011-12-30T10:00Z.
    const option = lineOver("2011-12-27T00:00:00Z", "2012-01-02T00:00:00Z");
    expect(marksOf(option, "Pacific/Apia")).toEqual([
      "2011-12-27T10:00Z",
      "2011-12-28T10:00Z",
      "2011-12-29T10:00Z",
      "2011-12-30T10:00Z",
      "2011-12-31T10:00Z",
      "2012-01-01T10:00Z",
    ]);
  });

  it("al acercar con el zoom, las marcas se calculan para lo que se ve", () => {
    const option = lineOver(
      "2026-01-01T00:00:00Z",
      "2026-12-31T00:00:00Z",
      {},
      { dataZoom: [{ type: "inside" }] },
    );
    const { chart, handle, marks } = open(option, "Asia/Kolkata");
    const months = marks();
    chart.dispatchAction({
      type: "dataZoom",
      startValue: Date.parse("2026-05-02T00:00:00Z"),
      endValue: Date.parse("2026-05-07T00:00:00Z"),
    });
    svgOf(chart);
    const days = marks();
    handle.dispose();
    expect(months).toContain("2026-02-28T18:30Z");
    expect(days).toEqual([
      "2026-05-02T18:30Z",
      "2026-05-03T18:30Z",
      "2026-05-04T18:30Z",
      "2026-05-05T18:30Z",
      "2026-05-06T18:30Z",
    ]);
  });

  it("datos nuevos y otro tema conservan la zona", () => {
    const { handle, marks } = open(
      lineOver("2026-04-02T00:00:00Z", "2026-04-08T00:00:00Z"),
      "Asia/Kolkata",
    );
    handle.setOption(lineOver("2026-09-03T00:00:00Z", "2026-09-09T00:00:00Z"));
    const changed = marks();
    handle.setTheme(chartTheme(factoryTheme, "dark"));
    const repainted = marks();
    handle.dispose();
    expect(changed[0]).toBe("2026-09-03T18:30Z");
    expect(repainted).toEqual(changed);
  });

  it("con barras, que ensanchan el eje, las marcas siguen en la medianoche del espacio", () => {
    const option: ChartOption = {
      xAxis: { type: "time" },
      yAxis: { type: "value" },
      series: [
        {
          type: "bar",
          data: [1, 2, 3, 4, 5, 6, 7].map((day) => [`2026-09-0${day}T18:30:00Z`, day]),
        },
      ],
    };
    const found = marksOf(option, "Asia/Kolkata");
    expect(found.length).toBeGreaterThanOrEqual(6);
    expect(found.filter((mark) => !mark.endsWith("T18:30Z"))).toEqual([]);
  });

  it("`minInterval` pide marcas no más finas que una semana", () => {
    const option = lineOver("2026-09-01T00:00:00Z", "2026-09-10T00:00:00Z", {
      minInterval: 7 * 86_400_000,
    });
    expect(marksOf(option, "Asia/Kolkata")).toEqual(["2026-09-06T18:30Z"]);
  });

  it("lo dibujado en el eje son medianoches del espacio", () => {
    const axis = { valueFormat: { kind: "datetime", dateStyle: "short", timeStyle: "short" } };
    const hours = (timeZone: string, from: string, to: string) => {
      const option = lineOver(from, to, { ...axis, splitNumber: 2 });
      const { chart, handle } = open(option, timeZone);
      const found = [...svgOf(chart).matchAll(/>[34]\/9\/26, (\d+:\d+)</g)].map(([, hour]) => hour);
      handle.dispose();
      return [...new Set(found)];
    };
    expect({
      santiago: hours("America/Santiago", "2026-09-03T04:00:00Z", "2026-09-05T04:00:00Z"),
      kolkata: hours("Asia/Kolkata", "2026-09-02T18:30:00Z", "2026-09-04T18:30:00Z"),
    }).toEqual({ santiago: ["0:00"], kolkata: ["0:00"] });
  });

  it("pedir muchísimas marcas no pasa del tope", () => {
    const option = lineOver("2000-01-01T00:00:00Z", "2026-01-01T00:00:00Z", { splitNumber: 1e9 });
    const found = marksOf(option, "Asia/Kolkata");
    expect(found.length).toBeGreaterThan(100);
    expect(found.length).toBeLessThanOrEqual(1_000);
  });

  it("un paso de miles de años no pregunta por días de antes del año 1", () => {
    const option = lineOver("0001-02-01T00:00:00Z", "9999-06-01T00:00:00Z", { splitNumber: 2 });
    expect(marksOf(option, "Asia/Kolkata")).toEqual(["4999-12-31T18:30Z"]);
  });

  it("instantes fuera de los años que se pueden escribir no cortan el dibujo", () => {
    const option: ChartOption = {
      xAxis: { type: "time" },
      yAxis: { type: "value" },
      series: [
        {
          type: "line",
          data: [
            [-8e15, 1],
            [8e15, 2],
          ],
        },
      ],
    };
    expect(marksOf(option, "Asia/Kolkata")).toEqual([]);
  });

  it("sin zona horaria el gráfico se dibuja y cada marca dice que no la hay", () => {
    const { chart, handle } = open(
      lineOver("2026-09-03T00:00:00Z", "2026-09-09T00:00:00Z"),
      undefined,
    );
    const drawn = svgOf(chart);
    handle.dispose();
    expect(drawn).toContain("‹no_time_zone›");
  });

  it("una opción no fija sus propias marcas en un eje de tiempo", () => {
    for (const piece of ["axisLabel", "axisTick"]) {
      const option = lineOver("2026-09-03T00:00:00Z", "2026-09-09T00:00:00Z", {
        [piece]: { customValues: ["2026-09-04T00:00:00Z"] },
      });
      expect(() => open(option, "Asia/Kolkata")).toThrow(`xAxis.${piece}.customValues`);
    }
  });
});

/**
 * El tramo de un eje es un número real: un instante en milisegundos puede traer fracción (un dato
 * con microsegundos, una cuenta con segundos) y el eje empieza y termina donde empiezan y terminan
 * los datos. Una marca es un milisegundo entero. Con el código de main estos gráficos se dibujaban;
 * la capa no puede dejar de dibujarlos.
 */
describe("un tramo con fracciones de milisegundo", () => {
  const DAY = 86_400_000;
  const MIDNIGHT_KOLKATA = Date.parse("2026-09-03T18:30:00Z");

  function line(data: Array<[number | null, number | null]>, extra: object = {}): ChartOption {
    return {
      xAxis: { type: "time" },
      yAxis: { type: "value" },
      series: [{ type: "line", data }],
      ...extra,
    };
  }

  it("datos con fracción dan las mismas marcas que sin ella", () => {
    const whole = line([
      [MIDNIGHT_KOLKATA, 1],
      [MIDNIGHT_KOLKATA + 5 * DAY, 2],
    ]);
    const fraction = line([
      [MIDNIGHT_KOLKATA + 0.123, 1],
      [MIDNIGHT_KOLKATA + 5 * DAY + 0.456, 2],
    ]);
    const hours = line([
      [MIDNIGHT_KOLKATA + 0.001, 1],
      [MIDNIGHT_KOLKATA + 5 * 3_600_000 + 0.25, 2],
    ]);
    expect(marksOf(fraction, "Asia/Kolkata")).toEqual(
      marksOf(whole, "Asia/Kolkata").filter((mark) => mark !== "2026-09-03T18:30Z"),
    );
    expect(marksOf(hours, "America/Santiago")).toEqual([
      "2026-09-03T19:00Z",
      "2026-09-03T20:00Z",
      "2026-09-03T21:00Z",
      "2026-09-03T22:00Z",
      "2026-09-03T23:00Z",
    ]);
  });

  it("antes de 1970, con fracción, las marcas siguen en la medianoche del espacio", () => {
    const from = Date.parse("1969-12-20T18:30:00Z") - 0.75;
    const option = line([
      [from, 1],
      [from + 4 * DAY, 2],
    ]);
    expect(marksOf(option, "Asia/Kolkata")).toEqual([
      "1969-12-20T18:30Z",
      "1969-12-21T18:30Z",
      "1969-12-22T18:30Z",
      "1969-12-23T18:30Z",
    ]);
  });

  it("al acercar con el zoom un tramo con fracción, se dibuja", () => {
    const option = line(
      [
        [MIDNIGHT_KOLKATA + 0.3, 1],
        [MIDNIGHT_KOLKATA + 7 * DAY + 0.7, 2],
      ],
      { dataZoom: [{ type: "inside" }] },
    );
    const { chart, handle, marks } = open(option, "Asia/Kolkata");
    chart.dispatchAction({ type: "dataZoom", start: 12.345678, end: 87.654321 });
    svgOf(chart);
    const found = marks();
    handle.dispose();
    expect(found.length).toBeGreaterThan(0);
    expect(found.filter((mark) => !mark.endsWith("T18:30Z"))).toEqual([]);
  });

  it("un tramo sin ningún milisegundo entero adentro no lleva marcas", () => {
    expect(
      timeTicks(1_000.2, 1_000.8, 1, { timeZone: "Asia/Kolkata", weekStart: 1 }).values,
    ).toEqual([]);
  });

  it("una serie vacía o con todos sus puntos sin dato se dibuja", () => {
    const series: Array<Array<[number | null, number | null]>> = [
      [],
      [[null, null]],
      [[MIDNIGHT_KOLKATA + 0.5, null]],
    ];
    for (const data of series) {
      const { chart, handle } = open(line(data), "Asia/Kolkata");
      expect(svgOf(chart)).toContain("<svg");
      handle.dispose();
    }
  });
});

/**
 * Tramos generados con una semilla fija (clase K10: entrada de afuera con forma rara): bordes
 * reales con o sin fracción, en cualquier parte de los años 0001 a 9999, de un milisegundo a unos
 * 10.000 años, y pasos de cualquier largo. Ninguno lanza, y toda marca es un milisegundo entero
 * del tramo, sin repetir, que cae en una hora redonda del reloj de la zona o en el comienzo de un
 * día.
 */
describe("tramos generados", () => {
  const ZONES = [
    "America/Santiago",
    "Asia/Kolkata",
    "Asia/Kathmandu",
    "Australia/Lord_Howe",
    "America/Havana",
    "Asia/Beirut",
    "Pacific/Apia",
    "Pacific/Chatham",
    "America/St_Johns",
    "UTC",
  ];
  const DAY = 86_400_000;
  /** Lo que dura la unidad de una marca dentro del día: su reloj es múltiplo de eso. */
  const YEAR_1 = Date.parse("0001-01-01T00:00:00Z");
  const YEAR_9999_END = Date.parse("9999-12-31T23:59:59Z");
  const CLOCK_UNITS: Record<string, number> = {
    millisecond: 1,
    second: 1_000,
    minute: 60_000,
    hour: 3_600_000,
  };

  /** Números pseudoaleatorios con semilla (mulberry32): la misma corrida siempre. */
  function random(seed: number): () => number {
    let state = seed >>> 0;
    return () => {
      state = (state + 0x6d2b79f5) >>> 0;
      let t = state;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
    };
  }

  it("ninguno lanza y cada marca es un instante redondo de la zona", () => {
    const next = random(641);
    const problems: string[] = [];
    let checked = 0;
    for (let round = 0; round < 400; round += 1) {
      const timeZone = ZONES[Math.floor(next() * ZONES.length)] ?? "UTC";
      const fraction = next() < 0.5 ? next() : 0;
      // La mitad de los tramos, cerca de hoy; la otra mitad, en cualquier parte de los años 0001
      // a 9999 (y un poco más allá: esos no llevan marcas).
      const near = next() < 0.5;
      const from =
        Math.floor(near ? (next() * 2 - 1) * 2e12 : YEAR_1 + next() * (YEAR_9999_END - YEAR_1)) +
        fraction;
      const span = 10 ** (next() * 14.5);
      const to = from + span;
      const wanted = span / (1 + next() * 20);
      const calendar = { timeZone, weekStart: 1 + Math.floor(next() * 7) };
      const where = `${timeZone} ${from} ${to} ${wanted}`;
      let found: { unit: string; values: number[] };
      try {
        found = timeTicks(from, to, wanted, calendar);
      } catch (error) {
        problems.push(`${where}: ${String(error)}`);
        continue;
      }
      const zone = zoneClock(timeZone);
      for (const [index, value] of found.values.entries()) {
        checked += 1;
        const before = found.values[index - 1];
        if (!Number.isInteger(value) || value < from || value > to) {
          problems.push(`${where}: ${value} fuera del tramo`);
        } else if (before !== undefined && before >= value) {
          problems.push(`${where}: ${value} no va después de ${before}`);
        } else {
          const { wall } = zone.at(value);
          const startsDay = zone.startOfDay(Math.floor(wall / DAY)) === value;
          const unit = CLOCK_UNITS[found.unit];
          const round = unit !== undefined && wall % unit === 0;
          if (!startsDay && !round) problems.push(`${where}: ${value} no es redondo en la zona`);
        }
      }
    }
    expect(problems).toEqual([]);
    // Que la prueba haya mirado marcas, y no solo tramos vacíos.
    expect(checked).toBeGreaterThan(1_000);
  });
});
