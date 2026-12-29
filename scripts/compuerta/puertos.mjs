// A port written into a test (K3, ADR 0139): two runs at once, or one that stayed alive, step on
// each other. The ones of the end-to-end tests live in a single file, from where the turn reads
// them; a test asks for a free one (port 0).

/** The only file that may write ports. */
export const WHERE_PORTS_GO = "apps/web/e2e/env.ts";

const PORT_SHAPES = [
  // An address of this machine with its port, also inside a URL.
  /(?:\blocalhost|\b127\.0\.0\.1|\b0\.0\.0\.0|\[::1?\]):[1-9]\d{1,4}\b/,
  // `port: 4000`, `PORT=4000`, `SMTP_PORT: "4000"`, `puerto = 4000`.
  /(?:\b(?:port|puerto)|[A-Za-z0-9]_?(?:PORT|Port|Puerto)|\bPORT|_PUERTO)["']?\s*[:=]\s*["']?[1-9]\d{1,4}\b/,
  /\blisten\(\s*[1-9]\d{1,4}\b/,
  /(?:--port|--puerto)(?:=|\s+|["'],\s*["'])[1-9]\d{1,4}\b/,
];

/** Whether the line (without comments) writes a port. */
export function writesAPort(text) {
  return PORT_SHAPES.some((shape) => shape.test(text));
}
