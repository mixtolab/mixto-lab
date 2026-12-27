/**
 * La opción del gráfico del árbol de rectángulos, armada con lo que leyó el modelo. Solo dice
 * datos, disposición y lo que dice cada rectángulo (`labelShows`, ADR 0204): los colores, la letra
 * y cómo se escribe cada valor los pone la capa (ADR 0194). Solo una hoja declara su fila (`row`,
 * ADR 0205): un grupo no es una fila, y su clic no debe salir igual que el de su primera hoja.
 * `nodeClick` va apagado: el clic elige, no acerca.
 */
import type { ChartOption } from "@mixto/charts";
import type { ValueFormat } from "@mixto/core/format";
import type { TreemapModel } from "./model";
import type { Labels } from "./options";

/** Los nombres ya escritos: el de cada grupo y el de cada rectángulo, en el orden del modelo. */
export interface TreemapNames {
  readonly groups: readonly string[];
  readonly leaves: readonly (readonly string[])[];
}

/**
 * Cómo se llama la serie: `label`, el rótulo de la columna del valor, o `null` si no tiene; y
 * `value`, la clave neutra que dice el aviso en su lugar. Con dos niveles, la librería le pone
 * encabezado a la raíz con el nombre de la serie: va el rótulo, y sin rótulo no va encabezado
 * (ni una franja vacía). El nombre técnico de la columna no se dibuja nunca (ADR 0193).
 */
export interface TreemapSeriesName {
  readonly label: string | null;
  readonly value: string;
}

export function treemapOption(
  model: TreemapModel,
  names: TreemapNames,
  seriesName: TreemapSeriesName,
  labels: Labels,
  valueFormat: ValueFormat | null,
): ChartOption {
  const leavesOf = (index: number) =>
    (model.groups[index]?.leaves ?? []).map((leaf, at) => ({
      name: names.leaves[index]?.[at] ?? "",
      value: leaf.value,
      ...(leaf.row === null ? {} : { row: leaf.row }),
    }));
  const data =
    model.levels === 1
      ? leavesOf(0)
      : model.groups.map((group, index) =>
          // «Otros» es un rectángulo suelto al final: no es un grupo con partes que nombrar.
          group.rest
            ? { name: names.groups[index] ?? "", value: group.value }
            : { name: names.groups[index] ?? "", value: group.value, children: leavesOf(index) },
        );
  return {
    tooltip: { trigger: "item" },
    series: [
      {
        type: "treemap",
        name: seriesName.label ?? seriesName.value,
        labelShows: labels,
        breadcrumb: { show: false },
        roam: false,
        nodeClick: false,
        ...(model.levels === 2 ? { upperLabel: { show: true } } : {}),
        ...(model.levels === 2 && seriesName.label === null
          ? { levels: [{ upperLabel: { show: false } }, {}] }
          : {}),
        ...(valueFormat ? { valueFormat } : {}),
        data,
      },
    ],
  };
}
