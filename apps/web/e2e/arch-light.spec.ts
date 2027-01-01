import { ARCHES, glassOf, type Rgb, sunAt, toLight } from "../src/components/arch-light/scene";
import { FRAGMENT, VERTEX } from "../src/components/arch-light/shader";
import { expect, type Page, test } from "./fixtures";

/**
 * Where the light of the public screens falls (ADR 0355), read from the points it draws. The sun,
 * the hour and the heights are given by hand, so that each case is always the same drawing.
 */

/** Points between two arches, and row where the wall meets the floor. */
const UNIT = 120;
const FLOOR = 90;
/** In the same place as `engine.ts` puts it. */
const EYE = [1.5, 5.2] as const;
/** Half an arch and the thickness of the wall, in units, as in the shader. */
const HALF = 0.3;
const DEEP = 0.42;

interface Moment {
  night: boolean;
  sun: readonly [number, number];
  /** Where whoever looks stands, in arches from the first. */
  eye: number;
  dawn: number;
  tall: number[];
}

const DAY: Moment = {
  night: false,
  sun: [0, 0.74],
  eye: 0.7,
  dawn: 1,
  tall: [1.6, 2.1, 1.3, 1.8, 1.5],
};

type Row = Rgb[];

function valuesOf({ night, sun, eye, dawn, tall }: Moment): Record<string, number[]> {
  const first = UNIT / 2;
  return {
    size: [tall.length * UNIT, 2 * FLOOR],
    lens: [UNIT, FLOOR, first, first + eye * UNIT],
    eye: [...EYE],
    sun: [...sun],
    count: [tall.length],
    time: [20],
    dark: [night ? 1 : 0],
    dawn: [dawn],
    // Without the bare wall of the form: every arch is seen whole.
    clear: [-2, -1],
    above: [0],
    wall: toLight(night ? [26, 26, 25] : [255, 255, 255]),
    hue: glassOf(toLight(night ? [116, 129, 234] : [75, 91, 214]), night),
  };
}

/**
 * Draws each moment and returns the rows asked for, counted from the line of the floor upwards. All
 * of them at once: what takes long is preparing the drawing, not drawing it.
 */
async function rowsOf(page: Page, moments: Moment[], rows: number[]): Promise<Row[][]> {
  return page.evaluate(
    ({ sources, width, height, drawings, rows }) => {
      const gl = new OffscreenCanvas(width, height).getContext("webgl2", {
        alpha: false,
        antialias: false,
      });
      const program = gl?.createProgram();
      if (!gl || !program) throw new Error("this browser has no WebGL2");
      for (const [index, source] of sources.entries()) {
        const shader = gl.createShader(index ? gl.FRAGMENT_SHADER : gl.VERTEX_SHADER);
        if (!shader) throw new Error("no shader");
        gl.shaderSource(shader, source);
        gl.compileShader(shader);
        gl.attachShader(program, shader);
      }
      gl.linkProgram(program);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
        throw new Error(gl.getProgramInfoLog(program) ?? "the drawing does not compile");
      }
      gl.useProgram(program);
      return drawings.map(({ values, heights }) => {
        for (const [name, value] of Object.entries(values)) {
          const at = gl.getUniformLocation(program, name);
          if (value.length === 1) gl.uniform1fv(at, value);
          if (value.length === 2) gl.uniform2fv(at, value);
          if (value.length === 3) gl.uniform3fv(at, value);
          if (value.length === 4) gl.uniform4fv(at, value);
        }
        gl.uniform1fv(gl.getUniformLocation(program, "tall"), heights);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        return rows.map((row) => {
          const points = new Uint8Array(width * 4);
          gl.readPixels(0, row, width, 1, gl.RGBA, gl.UNSIGNED_BYTE, points);
          return Array.from({ length: width }, (_, x): [number, number, number] => [
            points[x * 4] ?? 0,
            points[x * 4 + 1] ?? 0,
            points[x * 4 + 2] ?? 0,
          ]);
        });
      });
    },
    {
      sources: [VERTEX, FRAGMENT],
      width: Math.max(...moments.map(({ tall }) => tall.length)) * UNIT,
      height: 2 * FLOOR,
      drawings: moments.map((moment) => ({
        values: valuesOf(moment),
        heights: Array.from({ length: ARCHES }, (_, arch) => moment.tall[arch] ?? 0),
      })),
      rows: rows.map((row) => FLOOR + row),
    },
  );
}

/** The points of a row that are in an arch, without the last two of each side. */
const inside = (arch: number): number[] => {
  const middle = UNIT / 2 + arch * UNIT;
  const half = HALF * UNIT - 2;
  return Array.from({ length: 2 * half + 1 }, (_, step) => middle - half + step);
};

/** What is not noticed: the grain of the picture is of two. */
const LEVELS = 6;
/** What the edge of the light can move to the side from one row to the next, in points. */
const ASIDE = 5;

/**
 * How far apart the two sides of the line of the floor are in an arch, in levels of 255: what each
 * point has above that is not between the darkest and the lightest it has right below.
 */
function breakAt(above: Row, below: Row, arch: number): number {
  const apart = inside(arch).flatMap((x) => {
    const near = below.slice(x - ASIDE, x + ASIDE + 1);
    return (above[x] ?? []).map((level, channel) => {
      const levels = near.map((point) => point[channel] ?? 0);
      return Math.max(Math.min(...levels) - level, level - Math.max(...levels));
    });
  });
  return Math.max(...apart);
}

/** The furthest the sun goes to each side, on its own and with the pointer, and the middle. */
const SUNS = [
  sunAt((3 * Math.PI) / (2 * 0.13), { x: 1, y: 1 }),
  sunAt((3 * Math.PI) / (2 * 0.13), { x: 0, y: 0 }),
  [0, 0.74],
  sunAt(Math.PI / (2 * 0.13), { x: 0, y: 0 }),
  sunAt(Math.PI / (2 * 0.13), { x: -1, y: -1 }),
] as const;

for (const night of [false, true]) {
  test(`arch light: the light crosses the line of the floor without a break, ${night ? "at night" : "by day"}`, async ({
    page,
  }) => {
    const moments = SUNS.flatMap((sun) =>
      [0.7, 2].flatMap((eye) =>
        [0.3, 1].flatMap((dawn) =>
          [DAY.tall, [0.8, 0.75, 3.2, 0.9, 2.6]].map((tall) => ({ night, sun, eye, dawn, tall })),
        ),
      ),
    );
    const drawn = await rowsOf(page, moments, [0, -1]);
    for (const [index, moment] of moments.entries()) {
      const [above = [], below = []] = drawn[index] ?? [];
      for (const arch of moment.tall.keys()) {
        const said = `arch ${arch}, ${JSON.stringify(moment)}`;
        expect(breakAt(above, below, arch), said).toBeLessThanOrEqual(LEVELS);
      }
    }
  });
}

test("arch light: with the sun to one side, the floor of the opening has the shadow of its wall", async ({
  page,
}) => {
  const [sun] = SUNS;
  const [[row = []] = []] = await rowsOf(page, [{ ...DAY, sun }], [0]);
  for (const arch of DAY.tall.keys()) {
    const points = inside(arch);
    const lit = points.filter((x) => (row[x]?.[0] ?? 0) < 180);
    // What the wall covers is what the light moves sideways while it crosses it.
    const covered = Math.abs(sun[0]) * DEEP * UNIT;
    expect(Math.abs(points.length + 4 - covered - lit.length), `arch ${arch}`).toBeLessThan(6);
  }
});

test("arch light: the reflection is as wide as the glass, not as the opening in front of it", async ({
  page,
}) => {
  // The light goes to the other side, so that under these arches only the reflection is left.
  const moment: Moment = { ...DAY, night: true, sun: [0.38, 0.74] };
  const [[row = []] = []] = await rowsOf(page, [moment], [-12]);
  const green = (x: number) => (row[Math.round(x)] ?? [0, 0, 0])[1];
  for (const arch of [3, 4]) {
    const right = UNIT / 2 + (arch + HALF) * UNIT;
    // Seen from the eye, the glass ends before its opening: the wall has a thickness.
    const hidden = (((arch + HALF - moment.eye) * DEEP) / (EYE[1] + DEEP)) * UNIT;
    const wall = green(right + 12);
    const glass = green(right - hidden - 10) - wall;
    expect(glass, `arch ${arch}`).toBeGreaterThan(15);
    expect(green(right - 5) - wall, `arch ${arch}`).toBeLessThan(glass / 3);
  }
});

test("arch light: in a very wide window no arch lets the glass of the next one be seen through the wall", async ({
  page,
}) => {
  const moment = { ...DAY, tall: Array.from({ length: ARCHES }, () => 1.6) };
  const [[row = []] = []] = await rowsOf(page, [moment], [40]);
  // From the third on, what is at the right of each opening is the side of the wall.
  for (let arch = 2; arch < ARCHES; arch++) {
    const right = Math.round(UNIT / 2 + (arch + HALF) * UNIT);
    expect(row[right - 5]?.[0], `arch ${arch}`).toBeGreaterThan(150);
  }
});
