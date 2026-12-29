// A process that keeps one core busy while the tests run on a loaded machine (K2, ADR 0139).
// It has no deadline: it lives as long as its input stays open. Only the gate holds the pipe, so if
// the gate dies, even with `kill -9`, the system closes it and this process ends.
const exit = () => process.exit(0);
process.stdin.on("end", exit);
process.stdin.on("error", exit);
process.stdout.on("error", exit);
process.stdin.resume();

function burn() {
  const end = performance.now() + 20;
  while (performance.now() < end) {
    // keeps the core busy; between rounds it checks whether the input was closed
  }
  setImmediate(burn);
}

process.stdout.write("listo\n");
burn();
