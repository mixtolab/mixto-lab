/** Where the arches go and how they move (ADR 0355). How it looks is checked in the browser. */
import { describe, expect, it } from "vitest";
import {
  ARCHES,
  EVEN,
  FADE,
  glassOf,
  glide,
  heightsAt,
  isNight,
  type Rgb,
  sceneFor,
  sunAt,
  toLight,
} from "./scene";
import { FRAGMENT } from "./shader";

const WIDTHS = [1024, 1280, 1440, 1920, 2560, 3440];
const HEIGHTS = [560, 720, 900, 1440];

describe("the form beside the arches", () => {
  const rooms = WIDTHS.flatMap((width) =>
    HEIGHTS.map((height) => {
      const formEnd = width * 0.08 + 384;
      return { width, height, formEnd, scene: sceneFor({ width, height, beside: true, formEnd }) };
    }),
  );

  it("no arch touches it, and between the two the wall has room to appear", () => {
    for (const { formEnd, width, scene } of rooms) {
      expect(scene.clear[0], String(width)).toBe(formEnd);
      expect(scene.clear[1] - scene.clear[0], String(width)).toBeGreaterThanOrEqual(88);
    }
  });

  it("the arches reach the other edge, and none goes out through the top", () => {
    for (const { width, height, scene } of rooms) {
      expect(scene.first + (scene.count - 0.5) * scene.unit).toBeGreaterThanOrEqual(width);
      expect(scene.count).toBeLessThanOrEqual(ARCHES);
      expect(scene.floor + scene.high * scene.unit, `${width}×${height}`).toBeLessThan(height);
      expect(scene.high).toBeGreaterThan(scene.low);
    }
  });
});

it("above the arches, on a narrow screen, they go from edge to edge", () => {
  for (const [width, height] of [
    [320, 256],
    [390, 400],
    [820, 720],
  ] as const) {
    const scene = sceneFor({ width, height, beside: false, formEnd: 9999 });
    expect(scene.first - scene.unit / 2).toBeLessThanOrEqual(0);
    expect(scene.first + (scene.count - 0.5) * scene.unit).toBeGreaterThanOrEqual(width);
    expect(scene.high).toBeGreaterThan(scene.low);
    // The top of the tallest one does not fade into the page.
    expect(scene.floor + scene.high * scene.unit).toBeLessThanOrEqual(height * FADE + 1e-9);
  }
});

describe("the movement", () => {
  const scene = sceneFor({ width: 1440, height: 900, beside: true, formEnd: 500 });

  it("keeps every arch between the shortest and the tallest", () => {
    for (let time = 0; time < 300; time += 0.7) {
      const heights = heightsAt(time, scene);
      expect(heights).toHaveLength(ARCHES);
      for (const height of heights) {
        expect(height).toBeGreaterThanOrEqual(scene.low);
        expect(height).toBeLessThanOrEqual(scene.high);
      }
    }
  });

  it("has no jumps, and there is always some arch at rest", () => {
    const step = 1 / 30;
    let before = heightsAt(0, scene);
    for (let time = step; time < 60; time += step) {
      const now = heightsAt(time, scene);
      const moved = now.map((height, arch) => Math.abs(height - (before[arch] ?? height)));
      expect(Math.max(...moved)).toBeLessThan(0.08);
      expect(moved.slice(0, scene.count).some((change) => change < 1e-9)).toBe(true);
      before = now;
    }
  });

  it("the light always comes from above, wherever the pointer is", () => {
    for (let time = 0; time < 200; time += 1) {
      for (const y of [-1, 0, 1]) expect(sunAt(time, { x: 1, y })[1]).toBeGreaterThan(0.3);
    }
  });

  it("starts and ends without a jump", () => {
    expect([glide(-1), glide(0), glide(0.5), glide(1), glide(2)]).toEqual([0, 0, 0.5, 1, 1]);
  });
});

it("it is night when the wall is dark, whatever the mode says", () => {
  expect(isNight(toLight([26, 26, 25]))).toBe(true);
  expect(isNight(toLight([255, 255, 255]))).toBe(false);
  expect(isNight(toLight([249, 249, 247]))).toBe(false);
});

describe("the light is of the color of the theme", () => {
  const colors: Record<string, Rgb> = {
    indigo: [75, 91, 214],
    "dark green": [59, 143, 62],
    navy: [45, 90, 132],
    orange: [224, 118, 47],
    ink: [11, 11, 11],
  };

  it("by day the glass is seen in that color, also when it is dark", () => {
    for (const [name, color] of Object.entries(colors)) {
      const wanted = toLight(color);
      const seen = glassOf(wanted, false).map((value) => 1 - Math.exp(-value * EVEN));
      for (const [channel, value] of wanted.entries()) {
        expect(Math.abs((seen[channel] ?? 0) - value), name).toBeLessThan(0.05);
      }
    }
  });

  it("at night it always lights, and white does not light more than a color", () => {
    const strength = (color: Rgb) => Math.max(...glassOf(toLight(color), true));
    for (const [name, color] of Object.entries(colors)) {
      expect(strength(color), name).toBeGreaterThan(0.3);
    }
    expect(strength([240, 239, 236])).toBeLessThan(strength([116, 129, 234]));
  });
});

it("the shader keeps as many heights as the scene gives it", () => {
  expect(FRAGMENT).toContain(`uniform float tall[${ARCHES}];`);
});
