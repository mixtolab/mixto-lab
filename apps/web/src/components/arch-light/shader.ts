import { ARCHES, FADE } from "./scene";

/**
 * The light that comes in through the arches of the logo (ADR 0355), solved for each pixel by
 * formula and in a single pass: a point of the floor is lit if the line from it to the sun crosses
 * the wall through an arch. One unit is the distance between two arches.
 */
export const VERTEX = `#version 300 es
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

export const FRAGMENT = `#version 300 es
precision highp float;
out vec4 frag;
uniform vec2 size;         // canvas, in device pixels
uniform vec4 lens;         // pixels per unit, floor line from below, x of the first arch, x of the eye (pixels)
uniform vec2 eye;          // height and distance of the eye, in units
uniform vec2 sun;          // how much the light moves sideways and up for each unit towards the wall
uniform float tall[${ARCHES}];
uniform float count, time, dark, dawn;
uniform vec2 clear;         // where the bare wall of the form ends, and where the first arch begins (pixels)
uniform float above;       // 1 when the form is above and the wall comes out of the page
uniform vec3 wall, hue;     // what the glass lets through (glassOf)

const float A = 0.3;       // half an arch: the same 30 to 20 as the logo
const float DEEP = 0.42;   // thickness of the wall

float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + 1.0), f.x), f.y);
}
float height(float i) { return i < 0.0 || i >= count ? -9.0 : tall[int(i)]; }

/** Which arch is in front of a point. */
float which(float x) { return floor(x + 0.5); }
/** Distance to the edge of one arch: negative inside. */
float edge(vec2 p, float i) {
  float h = height(i); if (h < -1.0) return 9.0;
  vec2 q = vec2(p.x - i, p.y - (h - A));
  return q.y > 0.0 ? length(q) - A : abs(q.x) - A;
}
/** The same, to the nearest one. */
float arch(vec2 p) {
  float i = which(p.x);
  return min(edge(p, i), min(edge(p, i - 1.0), edge(p, i + 1.0)));
}
float soft(float x) { return 0.5 + 0.5 * tanh(1.25 * x); }
/** The arches out of focus: how much of their light reaches a point when it comes spread by s. */
float blurred(vec2 p, float s) {
  float near = smoothstep(s, -s, arch(p));
  if (s < 0.14) return near;
  float i = which(p.x), sum = 0.0;
  for (float k = -2.0; k <= 2.0; k++) {
    float h = height(i + k); if (h < -1.0) continue;
    float x = p.x - i - k;
    sum += (soft((x + A) / s) - soft((x - A) / s)) * soft((h - A * 0.35 - p.y) / s);
  }
  return mix(near, sum, smoothstep(0.14, 0.38, s));
}
/** What a camera would do with that much light. */
vec3 film(vec3 e) { return 1.0 - exp(-e); }
/** One sky behind all the glass: how much light each point of it gives. */
float sky(vec2 p) {
  vec2 s = vec2(count * 0.5 - 0.4 + sun.x * 6.5, 0.9), r = (p - s) * vec2(1.0, 0.8);
  float low = exp(-max(p.y, 0.0) * 1.15), close = exp(-dot(r, r) * 0.55), wide = exp(-dot(r, r) * 0.08);
  float pour = noise(p * vec2(2.4, 0.32) + vec2(time * 0.03, -time * 0.05)) - 0.5;
  return 0.16 + 0.34 * wide + 1.5 * low * (0.5 + 0.5 * wide) + (dark > 0.5 ? 6.6 : 2.6) * close + 0.2 * pour;
}
/** Glass is never quite even: it leaves long, soft folds in the light that crosses it. */
float threads(vec2 p) {
  float bend = 0.35 * noise(p * vec2(1.1, 0.7) + vec2(time * 0.06, -time * 0.05));
  float a = noise(vec2(p.x * 7.0 + bend * 9.0, p.y * 0.55 - time * 0.06)), b = noise(vec2(p.x * 15.0 - bend * 14.0, p.y * 0.8 + time * 0.05 + 9.0));
  return smoothstep(0.35, 0.95, a) * 0.6 + smoothstep(0.5, 1.0, b) * 0.4;
}
/** Night has air: the light can be seen on its way to the floor. */
float air(vec2 p, float eyeX, float until) {
  float sum = 0.0;
  for (int k = 0; k < 7; k++) {
    float z = (float(k) + 0.5) * 0.42; if (z > until) break;
    float f = (eye.y - z) / eye.y; vec2 q = vec2(eyeX, eye.x) + (p - vec2(eyeX, eye.x)) * f;
    float above = smoothstep(-0.02, 0.22, q.y); if (above <= 0.0) continue;
    q += sun * z; float s = min(0.2, 0.06 + 0.08 * z), i = which(q.x), d = edge(q, i); if (d > s) continue;
    d = max(d, edge(q + sun * DEEP, i)); if (d > s) continue;
    sum += smoothstep(s, -s, d) * (0.4 + min(sky(q), 3.0)) * exp(-z * 0.35) * above;
  }
  return sum * 0.143;
}

/**
 * The wall has two faces: what comes through it crosses both, and by the same arch. The first point
 * is the one on the face that is seen softer.
 */
float through(vec2 p, float s, vec2 other, float t) {
  return min(blurred(p, s), smoothstep(t, -t, edge(other, which(p.x))));
}
/**
 * The floor. There is only one: the one inside an opening is the same, and there what is left to the
 * front of the wall (z) is negative. So the light and the reflection cross from one to the other whole.
 */
vec3 ground(vec2 p, float eyeX, bool night) {
  float dist = eye.x * eye.y / (eye.x - p.y), z = eye.y - dist, ahead = max(z, 0.0);
  float x = eyeX + (p.x - eyeX) * dist / eye.y, foot = dist / (eye.y * lens.x);
  // Where the light that reaches this point crossed the front of the wall, and where the glass.
  vec2 q = vec2(x + sun.x * ahead, sun.y * ahead / max(dawn, 0.02)), q2 = q + sun * (DEEP + min(z, 0.0));
  float pen = 0.008 + 0.03 * ahead + foot;
  float lit = through(q, pen, q2, 0.018 + 0.03 * z + foot) * exp(-ahead * 0.13) * dawn;
  float thread = lit > 0.0 && z > 0.0 ? threads(q2) * smoothstep(0.0, 0.6, z) : 0.0;
  float around = blurred(vec2(x + sun.x * ahead * 0.5, sun.y * ahead * 0.75), 0.3 + 0.42 * ahead) / (1.0 + 0.55 * ahead) * dawn;
  // The polish: the glass, upside down and less sharp the farther it is, seen through its opening.
  float near = ahead / dist, far = (z + DEEP) / dist;
  vec2 rise = vec2(x - eyeX, eye.x), m = vec2(x, 0.0) + rise * far;
  float cosine = eye.x / length(vec3(x - eyeX, eye.x, dist)), gloss = 0.06 + 0.8 * pow(1.0 - cosine, 5.0);
  float mirror = through(m, 0.012 + 0.16 * far, vec2(x, 0.0) + rise * near, 0.012 + 0.16 * near) * gloss * dawn;
  float side = smoothstep(-2.2, 0.2, p.x), e = sky(vec2(q2.x, q2.y * 0.8));
  if (night) return wall * mix(0.6, 0.42, side) + film(hue * (e * lit * (0.62 + 0.6 * thread) + around * 0.12 + sky(m) * mirror * 0.9));
  vec3 c = wall * (1.0 - side * (0.045 + 0.05 * exp(-ahead * 1.1)));
  c *= mix(vec3(1), film(hue * 3.4), min(0.5, around * 0.22));
  c *= mix(vec3(1), film(hue * (1.0 + 1.1 * e + 1.5 * thread + 1.1 * ahead)), lit * 0.96);
  return mix(c, film(hue * sky(m) * 1.2), mirror * 0.5 * (1.0 - lit * 0.7));
}

void main() {
  vec2 px = gl_FragCoord.xy;
  float S = lens.x, one = 1.0 / S;
  float eyeX = (lens.w - lens.z) / S;
  vec2 p = vec2((px.x - lens.z) / S, (px.y - lens.y) / S);
  vec3 c = vec3(0);
  bool night = dark > 0.5;
  // How much of this point is floor, and how much the edge of an opening. The floor is drawn in one
  // place, below: a processor works out both sides of a choice, and with two it takes a third longer.
  float floored = p.y < 0.0 ? 1.0 : 0.0, rim = 0.0;
  // The bare wall where the form rests. By day it is exactly the background of the theme.
  vec3 bare = night ? wall * 0.6 + film(hue * 0.006) : wall;
  if (px.x < clear.x) { c = bare; floored = 0.0; }
  else if (p.y >= 0.0) {
    // --- The wall, and what is seen through it ---
    float d = arch(p), up = 0.0;
    for (int k = 0; k < ${ARCHES}; k++) {
      if (float(k) >= count) break;
      float x = p.x - float(k) + sun.x * tall[k] / sun.y * 0.35;
      up += tall[k] * exp(-x * x * 0.8) * exp(-p.y * 0.85);
    }
    up *= 0.16 * dawn;
    float side = smoothstep(-2.2, 1.5, p.x);
    if (night) c = wall * (0.6 - 0.2 * side * smoothstep(0.5, 4.0, p.y)) + film(hue * up * 0.17);
    else c = wall * (1.0 - side * (0.035 + 0.03 * smoothstep(0.0, 4.5, p.y))) * mix(vec3(1), film(hue * 3.2), min(0.5, up * 0.2));
    c *= 1.0 - (night ? 0.35 : 0.06) * exp(-p.y * 9.0) * side;
    // The halo that the lens leaves around so much light.
    float halo = exp(-max(d, 0.0) * 4.2) * dawn;
    c = night ? c + film(hue * halo * 0.045) : c;
    vec2 dir = vec2(p.x - eyeX, p.y - eye.x) / eye.y;   // what the look moves for each unit of depth
    if (d < one) {
      float a = 0.0, b = DEEP, i = which(p.x), within = smoothstep(one, -one, d);
      vec2 q = p + dir * DEEP; float sill = dir.y < 0.0 ? p.y / -dir.y : 9.0;
      if (edge(q, i) >= 0.0) { for (int k = 0; k < 9; k++) { float m = (a + b) * 0.5; if (edge(p + dir * m, i) < 0.0) a = m; else b = m; } }
      else a = DEEP;
      if (sill < a) floored = within;
      else {
        // The thickness of the wall: it takes the color of the glass it is next to.
        float t = a / DEEP, near = sky(p + dir * a) * dawn, facing = 0.86 + 0.14 * smoothstep(-0.16, 0.16, p.x + dir.x * a - i);
        vec3 jamb = night ? wall * 0.55 + film(hue * near * (0.05 + 0.62 * t * t * t) * facing)
          : wall * mix(0.8, 0.93, t) * (0.94 + 0.06 * facing) * mix(vec3(1), film(hue * 3.0), (0.12 + 0.62 * t * t) * dawn);
        float e = edge(q, i);
        vec3 in_ = film(hue * sky(q) * dawn * (night ? 1.0 : 1.12) * (0.8 + 0.2 * smoothstep(0.0, -0.07, e)));
        if (!night) in_ = mix(wall * 0.9, in_, dawn);
        else in_ += wall * 0.5 * (1.0 - dawn);
        in_ = mix(jamb, in_, smoothstep(one * 0.8, -one * 0.8, e));
        c = mix(c, in_, within);
      }
    }
    // The edge of the opening, barely blunt: it catches the light on the side it comes from.
    rim = smoothstep(one * 1.4, 0.0, abs(d - one * 0.6));
  }
  if (floored > 0.0) c = mix(c, ground(p, eyeX, night), floored);
  c = night ? c + film(hue * rim * 0.32 * dawn * exp(-p.y * 0.25)) : mix(c, vec3(1), rim * 0.8);
  if (night && px.x >= clear.x) c += film(hue * (air(p, eyeX, 3.0) * 0.17 * dawn + 0.006));
  c = mix(bare, c, smoothstep(clear.x, clear.y, px.x));
  c = mix(c, wall, above * smoothstep(size.y * ${FADE}, size.y, px.y));
  c = clamp(c, 0.0, 1.0);
  c = mix(12.92 * c, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
  c += (hash(px + fract(time) * 61.0) - 0.5) * (dark > 0.5 ? 2.6 : 1.6) / 255.0;
  frag = vec4(c, 1);
}`;
