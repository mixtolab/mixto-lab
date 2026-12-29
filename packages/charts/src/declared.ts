/**
 * Lo que una opción declara y la capa dibuja (ADR 0194). Una opción no escribe estilo, pero hay
 * cosas que la librería solo sabe decir con estilo: una línea punteada, una barra que no se ve,
 * una banda sin relleno. La opción dice **qué es** y aquí se le pone el cómo. `option.ts` revisa
 * antes dónde puede ir cada declaración.
 *
 * - `series[i].projected: true`, en una línea: es una proyección y va punteada. Lleva el color de
 *   la serie que continúa: la de antes con el mismo `name` (`CONTINUES`, `series-colors.ts`). Fuera
 *   de eso, cada serie toma su color por su lugar, aunque se llame como otra.
 * - `series[i].compared: true`, en una línea: es el período con que se compara la serie de antes.
 *   Lleva su color (`FOLLOWS`, `series-colors.ts`), apagada, sin relleno y sin puntos.
 * - `series[i].muted: true`, on a line: what the others are compared against, in a quiet gray.
 * - `series[i].goalLine: true`, on a line: a goal to reach, dashed and gray (ADR 0296).
 * - `series[i].lastValue: true`, on a line: its last value is written at its end.
 * - `series[i].spacer: true`, en unas barras apiladas y sin nombre: solo sostiene a las que van
 *   encima (la base de una cascada). No se pinta, no responde al cursor, no sale en el aviso, en
 *   la leyenda ni en el resumen para lector de pantalla.
 * - `series[i].markArea.filled: false`: la banda no se rellena y solo deja su nombre (los
 *   cuadrantes de una dispersión).
 * - `series[i].labelShows`: qué dice la etiqueta de cada marca, el valor, la parte o el nombre
 *   (ADR 0204). La escribe `value-format.ts`; aquí solo se le quita a la librería.
 * - `series[i].markLine.data[j].valueIs` (y en `markPoint`): si el valor fijo lo puso una persona o
 *   sale de una cuenta. Lo lee `value-format.ts` para escribirlo; aquí solo se le quita a la
 *   librería.
 * - `series[i].shareStack: true`, en una pila de barras: se dibuja en partes y cada barra llega al
 *   100 % (ADR 0204). `value-format.ts` cambia los datos por sus partes; aquí solo se le quita a la
 *   librería.
 */

import { chartScale } from "@mixto/core";

type Dict = Record<string, unknown>;

/** La clave con que una serie le dice a la etapa del resumen que no se nombra (`spoken-values.ts`). */
export const UNSPOKEN = "mxUnspoken";

/**
 * La clave con que una proyección le dice a la etapa de los colores que continúa a la serie de
 * antes con su mismo nombre (`series-colors.ts`).
 */
export const CONTINUES = "mxContinues";

/** La clave con que una serie de comparación pide el color de la serie que va justo antes. */
export const FOLLOWS = "mxFollows";

/** Las marcas son apoyo: no responden al cursor ni abren aviso. Lo que dicen va en su etiqueta. */
const QUIET = { silent: true, tooltip: { show: false } };

function isDict(value: unknown): value is Dict {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function quietMark(series: Dict, kind: "markLine" | "markArea" | "markPoint"): Dict {
  const mark = series[kind];
  if (!isDict(mark)) return {};
  const { filled, ...rest } = mark;
  const data = Array.isArray(rest.data)
    ? rest.data.map((item: unknown) => {
        if (!isDict(item)) return item;
        const { valueIs: _written, ...drawn } = item;
        return drawn;
      })
    : rest.data;
  return {
    [kind]: {
      ...rest,
      ...(data === undefined ? {} : { data }),
      ...QUIET,
      ...(kind === "markArea" && filled === false ? { itemStyle: { opacity: 0 } } : {}),
    },
  };
}

/** The grays the theme gives to a muted line and to a target. */
export interface DeclaredTones {
  readonly muted: string;
  readonly guide: string;
}

const toneStyle = (color: string, style: Dict) => ({
  lineStyle: { color, ...style },
  itemStyle: { color },
  areaStyle: undefined,
});

/** La serie como la recibe la librería: sin las declaraciones y con lo que cada una pide. */
export function drawDeclared(series: Dict, tones?: DeclaredTones): Dict {
  const {
    projected,
    compared,
    muted,
    goalLine,
    lastValue,
    spacer,
    labelShows: _written,
    shareStack: _drawn,
    ...rest
  } = series;
  return {
    ...rest,
    ...(muted === true && tones ? toneStyle(tones.muted, {}) : {}),
    ...(goalLine === true && tones
      ? {
          ...toneStyle(tones.guide, { type: "dashed", width: chartScale.comparedLineWidth }),
          showSymbol: false,
        }
      : {}),
    ...(lastValue === true
      ? {
          endLabel: { ...(isDict(rest.endLabel) ? rest.endLabel : {}), show: true },
          // Lines that end close together push their values apart instead of writing over.
          labelLayout: { moveOverlap: "shiftY" },
        }
      : {}),
    ...quietMark(rest, "markLine"),
    ...quietMark(rest, "markArea"),
    ...quietMark(rest, "markPoint"),
    ...(projected === true ? { lineStyle: { type: "dashed" }, [CONTINUES]: true } : {}),
    ...(compared === true
      ? {
          lineStyle: { width: chartScale.comparedLineWidth, opacity: chartScale.comparedOpacity },
          itemStyle: { opacity: chartScale.comparedOpacity },
          showSymbol: false,
          [FOLLOWS]: true,
        }
      : {}),
    ...(spacer === true
      ? {
          itemStyle: { opacity: 0 },
          label: { show: false },
          emphasis: { disabled: true },
          ...QUIET,
          [UNSPOKEN]: true,
        }
      : {}),
  };
}
