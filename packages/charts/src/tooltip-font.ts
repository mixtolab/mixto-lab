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
  if (this.el) {
    this.el.silent = true;
    fitIn(this.el, String(content), this._zr.getWidth() ?? 0);
  }
};

/** What the border and the shadow of the box take on both sides, at most. */
const AROUND = 4;
/** A part of the text with its style, as the library itself reads it. */
const PART = /\{([a-zA-Z0-9_]+)\|([^}]*)\}/g;
/** What the color of a series and the air after it take, so that its name goes on under itself. */
const UNDER = " ".repeat(5);

/**
 * Being on the canvas, what does not fit in it is cut: a name longer than a narrow chart took its own
 * figure out of sight. There the name goes on in the next line, and the figure stays whole. The
 * library can fold on its own, but it splits the figures and joins the lines.
 */
function fitIn(box: NonNullable<typeof prototype.el>, content: string, canvas: number): void {
  const fits = (text: string) => {
    box.setStyle("text", text);
    return box.getBoundingRect().width <= canvas - AROUND;
  };
  if (canvas === 0 || fits(content)) return;
  const lines = content.split("\n").map((line, row) => {
    if (fits(line)) return line;
    const said = [...line.matchAll(PART)].filter(([, , text]) => text !== "");
    // What goes last is the figure. The first line has none: it says what is pointed at.
    const end = row === 0 && said.length === 1 ? line.length : (said.at(-1)?.index ?? line.length);
    const [names, figure] = [line.slice(0, end), line.slice(end)];
    const under = `\n${row === 0 ? "" : UNDER}`;
    const folded = (most: number) =>
      names.replace(PART, (part, style: string, text: string) =>
        text === "" ? part : `{${style}|${words(text, most).join(under)}}`,
      );
    // The widest that fits: each try is half of what was left.
    let narrow = 1;
    let wide = Math.max(1, ...said.map(([, , text = ""]) => text.length)) + 1;
    while (wide - narrow > 1) {
      const middle = Math.floor((narrow + wide) / 2);
      if (fits(folded(middle))) narrow = middle;
      else wide = middle;
    }
    const beside = folded(narrow) + figure;
    return fits(beside) ? beside : `${folded(narrow)}\n${figure}`;
  });
  box.setStyle("text", lines.join("\n"));
}

/** A text in lines of up to those characters, by its words; one that is longer is split. */
function words(text: string, most: number): string[] {
  const lines: string[] = [];
  for (const word of text.split(" ")) {
    const last = lines.at(-1);
    if (last !== undefined && last.length + 1 + word.length <= most) {
      lines[lines.length - 1] = `${last} ${word}`;
      continue;
    }
    const letters = Array.from(word);
    do lines.push(letters.splice(0, most).join(""));
    while (letters.length > 0);
  }
  return lines;
}
