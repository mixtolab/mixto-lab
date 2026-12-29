/** Entry point of the `check-config` command. The logic and its explanation are in `./check-config`. */
import { runCheckConfigCommand } from "./check-config";

process.exitCode = runCheckConfigCommand(process.env, (line) => process.stderr.write(`${line}\n`));
