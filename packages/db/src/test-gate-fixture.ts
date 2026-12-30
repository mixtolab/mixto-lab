/**
 * Child process of the gate tests (`test-gate.test.ts`): it asks for a reservation with the real
 * semaphore (another key space, with a small cap), reports through the output each time it does not get
 * in, warns when it gets in and stays alive with it until the parent kills it. It serves to see that, if
 * the owner dies or stops without releasing anything, the slots and admission come back by themselves.
 *
 * Usage: test-gate-fixture <space> <cap> <slots> [JSON options: starveAfterMs, stallMs, noticeMs]
 * Output, one line per thing: `espera|<reason>`, `aviso|<periodic notice>` (with `noticeMs`, the same
 * notice each test file gives, see `test-gate-notice.ts`) and `listo`.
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
