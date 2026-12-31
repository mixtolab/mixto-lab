/**
 * Draws the light of the public screens on a canvas and moves it (ADR 0355). It is downloaded apart,
 * once the form can already be used.
 */
import { FRESH, isImitated, paceAfter } from "./pace";
import { glassOf, glide, heightsAt, isNight, type Rgb, sceneFor, sunAt, toLight } from "./scene";
import { FRAGMENT, VERTEX } from "./shader";

export interface ArchLight {
  pause(paused: boolean): void;
  dispose(): void;
}

/** Without anyone touching anything for this long, the light stays still. */
const IDLE_MS = 60_000;
/** After this long without the pointer moving, half of the frames are enough. */
const CALM_MS = 1_500;
/** The height and the distance of whoever looks, in units. */
const EYE = [1.5, 5.2] as const;
const DAWN_SECONDS = 1.7;

const UNIFORMS = [
  "size",
  "lens",
  "eye",
  "sun",
  "tall",
  "count",
  "time",
  "dark",
  "dawn",
  "clear",
  "above",
  "wall",
  "hue",
] as const;
type Uniforms = Record<(typeof UNIFORMS)[number], WebGLUniformLocation | null>;

function compile(gl: WebGL2RenderingContext): Uniforms | null {
  const program = gl.createProgram();
  for (const [type, source] of [
    [gl.VERTEX_SHADER, VERTEX],
    [gl.FRAGMENT_SHADER, FRAGMENT],
  ] as const) {
    const shader = gl.createShader(type);
    if (!shader) return null;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
  // biome-ignore lint/correctness/useHookAtTopLevel: it is of WebGL, not of React.
  gl.useProgram(program);
  return Object.fromEntries(
    UNIFORMS.map((name) => [name, gl.getUniformLocation(program, name)]),
  ) as Uniforms;
}

/** What draws in this browser, by its name. */
function cardOf(gl: WebGL2RenderingContext): string {
  const named = gl.getExtension("WEBGL_debug_renderer_info");
  return String(gl.getParameter(named ? named.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
}

/** A color of the theme, however it is written, as an amount of light. */
function themeLight(variable: string): Rgb {
  const pixel = new OffscreenCanvas(1, 1).getContext("2d", { willReadFrequently: true });
  if (!pixel) return [1, 1, 1];
  pixel.fillStyle = getComputedStyle(document.documentElement).getPropertyValue(variable).trim();
  pixel.fillRect(0, 0, 1, 1);
  const [r = 0, g = 0, b = 0] = pixel.getImageData(0, 0, 1, 1).data;
  return toLight([r, g, b]);
}

/**
 * Lights the canvas up. `null` if this browser cannot draw it well: without WebGL2, or with a
 * graphics card that is imitated by the processor. `onTired` is called if it turns out that the
 * computer cannot keep up: the light is left still, and `pause(false)` tries again.
 */
export function lightArches(
  canvas: HTMLCanvasElement,
  form: HTMLElement,
  onTired: () => void,
): ArchLight | null {
  const gl = canvas.getContext("webgl2", {
    alpha: false,
    antialias: false,
    depth: false,
    failIfMajorPerformanceCaveat: true,
    powerPreference: "low-power",
  });
  if (!gl || isImitated(cardOf(gl))) return null;
  let at = compile(gl);
  if (!at) return null;

  const still = window.matchMedia("(prefers-reduced-motion: reduce)");
  const system = window.matchMedia("(prefers-color-scheme: dark)");
  const pointer = { x: 0, y: 0 };
  const lean = { x: 0, y: 0 };
  let scene = sceneFor({ width: 1, height: 1, beside: false, formEnd: 0 });
  let time = 20;
  let dawn = 0;
  let pace = FRESH;
  let paused = false;
  let frame = 0;
  let seen = 0;
  let drawn = 0;
  let touched = performance.now();
  let skipped = false;

  const draw = () => {
    if (!at || gl.isContextLost()) return;
    gl.uniform1f(at.time, time);
    gl.uniform1f(at.dawn, still.matches ? 1 : glide(dawn));
    gl.uniform1fv(at.tall, heightsAt(time, scene));
    gl.uniform2f(at.sun, ...sunAt(time, lean));
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };

  const measure = () => {
    if (!at || gl.isContextLost()) return;
    const { width, height } = canvas.getBoundingClientRect();
    if (width < 1 || height < 1) return;
    // The page decides where the form goes; here it is only looked at.
    const beside = getComputedStyle(canvas).position === "fixed";
    scene = sceneFor({ width, height, beside, formEnd: form.getBoundingClientRect().right });
    const ratio = Math.min(window.devicePixelRatio || 1, 1.5) * pace.detail;
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    gl.viewport(0, 0, canvas.width, canvas.height);
    const wall = themeLight("--mx-background");
    gl.uniform2f(at.size, canvas.width, canvas.height);
    gl.uniform4f(
      at.lens,
      scene.unit * ratio,
      scene.floor * ratio,
      scene.first * ratio,
      scene.eye * ratio,
    );
    gl.uniform2f(at.clear, scene.clear[0] * ratio, scene.clear[1] * ratio);
    gl.uniform1f(at.above, beside ? 0 : 1);
    gl.uniform2f(at.eye, ...EYE);
    gl.uniform1f(at.count, scene.count);
    const night = isNight(wall);
    gl.uniform1f(at.dark, night ? 1 : 0);
    gl.uniform3fv(at.wall, wall);
    gl.uniform3fv(at.hue, glassOf(themeLight("--mx-chart-1"), night));
    draw();
  };

  const run = () => {
    const awake = performance.now() - touched < IDLE_MS;
    if (frame || paused || still.matches || document.hidden || !awake) return;
    frame = requestAnimationFrame(tick);
  };
  const tick = (now: number) => {
    frame = 0;
    const waited = now - seen;
    seen = now;
    const { detail } = pace;
    pace = paceAfter(pace, waited);
    if (pace.tired) {
      paused = true;
      onTired();
      return;
    }
    if (pace.detail !== detail) measure();
    const calm = dawn >= 1 && now - touched > CALM_MS;
    skipped = calm && !skipped;
    if (!skipped) {
      const seconds = Math.min(0.05, Math.max(0, now - drawn) / 1000);
      drawn = now;
      time += seconds;
      dawn = Math.min(1, dawn + seconds / DAWN_SECONDS);
      const follow = 1 - Math.exp(-seconds * 2.2);
      lean.x += (pointer.x - lean.x) * follow;
      lean.y += (pointer.y - lean.y) * follow;
      draw();
    }
    run();
  };
  const wake = () => {
    touched = performance.now();
    if (!frame) {
      seen = touched;
      drawn = touched;
    }
    run();
  };

  const listening = new AbortController();
  const { signal } = listening;
  const settings = () => {
    measure();
    wake();
  };
  window.addEventListener(
    "pointermove",
    (event) => {
      if (event.pointerType !== "touch") {
        pointer.x = (event.clientX / window.innerWidth) * 2 - 1;
        pointer.y = 1 - (event.clientY / window.innerHeight) * 2;
      }
      wake();
    },
    { passive: true, signal },
  );
  window.addEventListener("pointerdown", wake, { passive: true, signal });
  window.addEventListener("keydown", wake, { signal });
  document.addEventListener("visibilitychange", wake, { signal });
  still.addEventListener("change", settings, { signal });
  system.addEventListener("change", settings, { signal });
  // The browser may take the graphics card away, for example on waking the computer up.
  canvas.addEventListener("webglcontextlost", (event) => event.preventDefault(), { signal });
  canvas.addEventListener(
    "webglcontextrestored",
    () => {
      at = compile(gl);
      settings();
    },
    { signal },
  );
  const resized = new ResizeObserver(measure);
  resized.observe(canvas);
  resized.observe(form);
  measure();
  wake();

  return {
    pause(next) {
      paused = next;
      pace = { ...pace, late: 0, tired: false };
      wake();
    },
    dispose() {
      listening.abort();
      resized.disconnect();
      cancelAnimationFrame(frame);
      paused = true;
    },
  };
}
