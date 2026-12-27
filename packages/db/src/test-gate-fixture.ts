/**
 * Proceso hijo de las pruebas de la compuerta (`test-gate.test.ts`): pide una reserva con el
 * semáforo de verdad (otro espacio de llaves, con un tope chico), cuenta por la salida cada vez que
 * no entra, avisa cuando entra y se queda vivo con ella hasta que el padre lo mate. Sirve para ver
 * que, si el dueño muere o se detiene sin soltar nada, los lugares y la admisión vuelven solos.
 *
 * Uso: test-gate-fixture <espacio> <tope> <lugares> [opciones en JSON: starveAfterMs, stallMs, noticeMs]
 * Salida, una línea por cosa: `espera|<motivo>`, `aviso|<aviso periódico>` (con `noticeMs`, el mismo
 * aviso que da cada archivo de pruebas, ver `test-gate-notice.ts`) y `listo`.
 */
import { type GateOptions, testGateAdminUrl } from "./test-gate";
import { acquireLeaseWithNotices } from "./test-gate-notice";

const [namespace, cap, size, extra] = process.argv.slice(2);
if (!namespace || !cap || !size) {
  process.stderr.write("uso: test-gate-fixture <espacio> <tope> <lugares> [opciones]\n");
  process.exit(2);
}
const parsed: unknown = extra ? JSON.parse(extra) : {};
const given =
  typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : {};
const options: { starveAfterMs?: number; stallMs?: number; noticeMs?: number } = {
  ...(typeof given.starveAfterMs === "number" ? { starveAfterMs: given.starveAfterMs } : {}),
  ...(typeof given.stallMs === "number" ? { stallMs: given.stallMs } : {}),
  ...(typeof given.noticeMs === "number" ? { noticeMs: given.noticeMs } : {}),
};
const gate: GateOptions = {
  adminUrl: testGateAdminUrl(),
  cap: Number(cap),
  namespace,
  label: "hijo-de-prueba",
  ...(options.starveAfterMs === undefined ? {} : { starveAfterMs: options.starveAfterMs }),
  ...(options.stallMs === undefined ? {} : { stallMs: options.stallMs }),
};
await acquireLeaseWithNotices(
  Number(size),
  { ...gate, onWait: (reason) => process.stdout.write(`espera|${reason}\n`) },
  {
    write: (line) => process.stdout.write(`aviso|${line}\n`),
    ...(options.noticeMs === undefined
      ? { firstGapMs: 1 << 30 }
      : { firstGapMs: options.noticeMs, maxGapMs: options.noticeMs }),
  },
);
process.stdout.write("listo\n");
setInterval(() => {}, 1 << 30);
