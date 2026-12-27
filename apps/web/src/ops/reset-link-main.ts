/** Punto de entrada del comando `reset-link`. La lógica y su explicación están en `./reset-link`. */
import { runResetLinkCommand } from "./reset-link";

process.exitCode = await runResetLinkCommand(process.argv.slice(2), process.env, {
  out: (line) => process.stdout.write(`${line}\n`),
  err: (line) => process.stderr.write(`${line}\n`),
});
