/// <reference path="./lang.d.ts" />
/**
 * The tooltip drawn as text (`richText`) does not receive the theme font: the library builds its
 * text and the styles of its parts without `fontFamily`, and falls into `sans-serif`; the spaces
 * following the color marker of each series, besides, fall into 12 px. Here it is added where it is
 * built, which is the only path every tooltip goes through.
 *
 * In the same place its touch is removed: the tooltip is drawn on the canvas, over the points, and
 * its size depends on the font. With the system font (ADR 0213) it came to cover the next point,
 * and a touch on that point picked the category instead of the point. The `series-clic-telefono`
 * walkthrough looks after it.
 *
 * It touches an internal piece of the exact version `package.json` fixes (6.1.0). If another
 * version changes it, `drawn.test.ts` goes red: the tooltip font stops being the theme's, or this
 * file does not find the method and fails on loading. No data is at stake (ADR 0142).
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
  // The base text: the spaces following the color marker go outside every part.
  this.el?.setStyle("fontFamily", family);
  this.el?.setStyle("fontSize", size);
  // The tooltip is drawn on the same canvas as the chart, on top of everything. If it received
  // touch, a point left underneath could not be picked: the click would fall on the tooltip and the
  // category would be picked (ADR 0205). There is nothing to touch in it, so it lets the touch
  // through.
  if (this.el) this.el.silent = true;
};
