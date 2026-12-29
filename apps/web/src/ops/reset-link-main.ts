/** Entry point of the `reset-link` command. The logic and its explanation are in `./reset-link`. */
import { runResetLinkCommand } from "./reset-link";

process.exitCode = await runResetLinkCommand(process.argv.slice(2), process.env, {
  out: (line) => process.stdout.write(`${line}\n`),
  err: (line) => process.stderr.write(`${line}\n`),
});
