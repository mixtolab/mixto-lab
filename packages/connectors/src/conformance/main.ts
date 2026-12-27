/** Punto de entrada del comando `conformance`. La lógica está en `./command`. */
import { runConformanceCommand } from "./command";

const code = await runConformanceCommand(process.argv.slice(2), process.env, {
  out: (line) => process.stdout.write(`${line}\n`),
  err: (line) => process.stderr.write(`${line}\n`),
});

// Un conector que deja algo vivo (una conexión, un temporizador) no puede dejar colgado al
// comando: una vez escrito el informe, se sale con su código.
const written = (stream: NodeJS.WriteStream) =>
  new Promise<void>((resolve) => {
    stream.write("", () => resolve());
  });
await Promise.all([written(process.stdout), written(process.stderr)]);
process.exit(code);
