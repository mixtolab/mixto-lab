/// <reference path="./lang.d.ts" />
/**
 * El aviso dibujado como texto (`richText`) no recibe la letra del tema: la librería arma su texto
 * y los estilos de sus partes sin `fontFamily`, y cae en `sans-serif`; los espacios que siguen al
 * marcador de color de cada serie, además, caen en 12 px. Aquí se le agrega donde se
 * arma, que es el único camino por el que pasa todo aviso.
 *
 * En el mismo lugar se le quita el toque: el aviso va dibujado en el lienzo, sobre los puntos, y
 * su tamaño depende de la letra. Con la letra del sistema (ADR 0213) llegó a tapar el punto de al
 * lado, y un toque sobre ese punto elegía la categoría en vez del punto. Lo cuida el recorrido
 * `series-clic-telefono`.
 *
 * Toca una pieza interna de la versión exacta que fija `package.json` (6.1.0). Si otra versión la
 * cambia, `drawn.test.ts` da rojo: la letra del aviso deja de ser la del tema, o este archivo no
 * encuentra el método y falla al cargar. No hay datos en juego (ADR 0142).
 */
import TooltipRichContent from "echarts/lib/component/tooltip/TooltipRichContent.js";

const prototype = TooltipRichContent.prototype;
const original = prototype.setContent;
if (typeof original !== "function") {
  throw new Error("charts: the tooltip of this library version has no setContent");
}

prototype.setContent = function (content, markup, tooltipModel, ...rest) {
  const family = tooltipModel.get(["textStyle", "fontFamily"]);
  const size = tooltipModel.get(["textStyle", "fontSize"]);
  for (const style of Object.values(markup.richTextStyles)) style.fontFamily = family;
  original.call(this, content, markup, tooltipModel, ...rest);
  // El texto base: los espacios que siguen al marcador de color van fuera de toda parte.
  this.el?.setStyle("fontFamily", family);
  this.el?.setStyle("fontSize", size);
  // El aviso va dibujado en el mismo lienzo que el gráfico, encima de todo. Si recibiera el toque,
  // un punto que quedó debajo no se podría elegir: el clic caería en el aviso y se elegiría la
  // categoría (ADR 0205). No hay nada que tocar en él, así que deja pasar el toque.
  if (this.el) this.el.silent = true;
};
