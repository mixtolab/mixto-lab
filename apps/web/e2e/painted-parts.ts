/**
 * How many of the stretches of a drawing of the document are really seen with their color. The HTML
 * says the color of each one, and not that it is seen: it may be under its mask, behind something or
 * without a size. So the pixels of the screen are read inside each of them.
 */
import type { Locator } from "@playwright/test";

/** `drawing`: the one with the stretches of a donut, a treemap or a 100 % bar (`data-stretch`). */
export async function paintedStretches(
  drawing: Locator,
): Promise<{ readonly drawn: number; readonly painted: number }> {
  const png = (await drawing.screenshot()).toString("base64");
  return drawing.evaluate(async (svg, data) => {
    const bytes = Uint8Array.from(atob(data), (char) => char.charCodeAt(0));
    const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
    const context = new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d");
    if (!context) throw new Error("no canvas");
    context.drawImage(bitmap, 0, 0);
    // The picture starts at the whole pixel where the drawing does.
    const box = svg.getBoundingClientRect();
    const [left, top] = [Math.floor(box.left), Math.floor(box.top)];
    const scale = bitmap.width / (Math.ceil(box.right) - left);
    const numbers = (color: string) => (color.match(/[\d.]+/g) ?? []).map(Number);
    const isAt = ({ x, y }: DOMPoint, color: readonly number[]) => {
      const { data: seen } = context.getImageData((x - left) * scale, (y - top) * scale, 1, 1);
      return color.slice(0, 3).every((value, at) => Math.abs(value - (seen[at] ?? 0)) <= 2);
    };
    const SIDE = 12;
    /** Most of it has its color: what is written over it, or its outline, takes the rest. */
    const isPainted = (path: SVGPathElement) => {
      const color = numbers(getComputedStyle(path).fill);
      const matrix = path.getScreenCTM();
      if (color.length < 3 || color[3] === 0 || !matrix) return false;
      const { x, y, width, height } = path.getBBox();
      const inside = Array.from({ length: SIDE * SIDE }, (_, at) => {
        const across = ((at % SIDE) + 0.5) / SIDE;
        const down = (Math.floor(at / SIDE) + 0.5) / SIDE;
        return new DOMPoint(x + across * width, y + down * height);
      }).filter((point) => path.isPointInFill(point));
      const seen = inside.filter((point) => isAt(point.matrixTransform(matrix), color));
      return inside.length > 0 && seen.length > inside.length / 2;
    };
    const stretches = [...svg.querySelectorAll<SVGPathElement>("path[data-stretch]")].filter(
      (path) => path.dataset.stretch !== "lost" && path.getAttribute("fill") !== "none",
    );
    return { drawn: stretches.length, painted: stretches.filter(isPainted).length };
  }, png);
}
