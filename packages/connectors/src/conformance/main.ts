/** Entry point of the `conformance` command. The logic is in `./command`. */
import { runConformanceCommand } from "./command";

const code = await runConformanceCommand(process.argv.slice(2), process.env, {
  out: (line) => process.stdout.write(`${line}\n`),
  err: (line) => process.stderr.write(`${line}\n`),
});

// A connector that leaves something alive (a connection, a timer) cannot leave the command hanging:
// once the report is written, it exits with its code.
const written = (stream: NodeJS.WriteStream) =>
  new Promise<void>((resolve) => {
    stream.write("", () => resolve());
  });
await Promise.all([written(process.stdout), written(process.stderr)]);
process.exit(code);
