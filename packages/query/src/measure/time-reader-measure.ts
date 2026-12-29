/**
 * How long it takes to read a series of instants in the workspace's zone, as the period comparison
 * does (`timeReader`, ADR 0162 and 0187). It is not a test: a time depends on the machine. It is
 * run by hand:
 *
 * pnpm exec tsx packages/query/src/measure/time-reader-measure.ts <zone> [instants]
 *
 * They are the cases of the review: in order, from the last backwards and shuffled (with a fixed
 * seed, like the rows of a query without order arrive). Each run builds its reader, like a
 * comparison. By default, 100,000 instants, the factory row cap.
 */
import { timeReader } from "../compare-times";

const [timezone, countText = "100000"] = process.argv.slice(2);
if (timezone === undefined) throw new Error("usage: time-reader-measure.ts <timezone> [count]");
const COUNT = Number(countText);
const RUNS = 3;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const START = Date.UTC(2020, 0, 1);

const instant = (epoch: number) => new Date(epoch).toISOString().replace(".000", "");
const series = (step: number, start = START) =>
  Array.from({ length: COUNT }, (_, index) => instant(start + index * step));

/** Shuffles with a fixed seed (Mulberry32 and Fisher-Yates): always the same order. */
function shuffled(values: string[]): string[] {
  let seed = 647;
  const random = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
  const copy = [...values];
  for (let index = copy.length - 1; index > 0; index -= 1) {
    const other = Math.floor(random() * (index + 1));
    const kept = copy[index] ?? "";
    copy[index] = copy[other] ?? "";
    copy[other] = kept;
  }
  return copy;
}

const CASES: [string, string[]][] = [
  ["Una por minuto, en orden", series(MINUTE)],
  ["Una por minuto, revuelta", shuffled(series(MINUTE))],
  ["Una por hora, en orden", series(HOUR)],
  ["Una por hora, de la última atrás", series(HOUR).reverse()],
  ["Una por hora, revuelta", shuffled(series(HOUR))],
  ["Una por día, revuelta", shuffled(series(DAY, Date.UTC(1800, 0, 1, 3)))],
];

const median = (values: number[]) =>
  [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

console.log(`${COUNT} instantes, ${timezone}, Node ${process.version}, mediana de ${RUNS}`);
console.log("| Serie | Leer |");
console.log("|---|---|");
for (const [name, values] of CASES) {
  const times: number[] = [];
  for (let run = 0; run < RUNS; run += 1) {
    const read = timeReader(timezone);
    const start = performance.now();
    for (const value of values) read(value);
    times.push(performance.now() - start);
  }
  console.log(`| ${name} | ${Math.round(median(times) ?? 0)} ms |`);
}
