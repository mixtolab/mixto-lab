// Runs a whole Mixto Lab on this computer, without Docker: a Postgres of its own, the server and the
// scheduler. The desktop window launches it and it also works from a terminal:
//
//   node main.mjs --resources <folder with node, postgres and server> --data <folder>
//
// It tells what it is doing on stdout, one JSON per line:
//   {"event":"step","step":"database" | "migrations" | "server"}
//   {"event":"ready","url":"http://localhost:47600"}
//   {"event":"failed","reason":"…","log":"<folder with the logs>"}
//
// It stops everything when it gets SIGTERM or SIGINT, or when its stdin closes. The last one covers a
// window that dies without saying goodbye: nothing is left running behind it.
import { join, resolve } from "node:path";
import { start } from "./start.mjs";

const option = (name) => {
  const at = process.argv.indexOf(`--${name}`);
  if (at === -1 || process.argv[at + 1] === undefined) throw new Error(`--${name} is missing`);
  return resolve(process.argv[at + 1]);
};
const tell = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
const [resources, data] = [option("resources"), option("data")];
let asked = false;
const leave = async (code) => {
  if (asked) return;
  asked = true;
  // Asked to stop while it was still starting: it ends starting, and then it stops well.
  const started = await starting.catch(() => null);
  await started?.stop();
  process.exit(code);
};
const failed = (reason) => {
  tell({ event: "failed", reason, log: join(data, "logs") });
  leave(1);
};
const starting = start({ resources, data, tell, onDeath: failed });
for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(signal, () => leave(0));
process.stdin.on("end", () => leave(0));
process.stdin.on("error", () => leave(0));
process.stdin.resume();
try {
  await starting;
} catch (error) {
  failed(error.message);
}
