/** Punto de entrada del comando `check-config`. La lógica y su explicación están en `./check-config`. */
import { runCheckConfigCommand } from "./check-config";

process.exitCode = runCheckConfigCommand(process.env, (line) => process.stderr.write(`${line}\n`));
