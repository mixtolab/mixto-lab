/**
 * Una línea resaltada conserva su color. Para el trazo y el área de una línea la librería aclara
 * por su cuenta el color de la serie, y un tema no puede decirle cuál es: cada serie tiene el
 * suyo. Aquí se le entrega, antes de dibujar, el color que ella misma le asignó a cada serie, así
 * que no se repite su reparto de la paleta (ADR 0142). Lo resaltado se sigue viendo en el grosor.
 */

/** Lo que se usa del modelo de la librería. */
export interface LineModels {
  eachSeriesByType(
    type: "line",
    each: (series: {
      option: { emphasis?: { lineStyle?: object; areaStyle?: object } };
      getData(): { getVisual(key: "style"): { stroke?: unknown; fill?: unknown } };
    }) => void,
  ): void;
}

export function keepLineColors(models: LineModels): void {
  models.eachSeriesByType("line", (series) => {
    const style = series.getData().getVisual("style");
    const color = style.stroke ?? style.fill;
    const emphasis = series.option.emphasis;
    // Un objeto nuevo en cada nivel: el que está puede ser el mismo del tema, que comparten todas.
    series.option.emphasis = {
      ...emphasis,
      lineStyle: { ...emphasis?.lineStyle, color },
      areaStyle: { ...emphasis?.areaStyle, color },
    };
  });
}
