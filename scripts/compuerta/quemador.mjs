// Un proceso que ocupa un núcleo mientras corren las pruebas con la máquina cargada (K2, ADR 0139).
// No tiene plazo: vive mientras su entrada siga abierta. La tubería la tiene solo la compuerta, así
// que si la compuerta muere, aunque sea con `kill -9`, el sistema la cierra y este proceso termina.
const salir = () => process.exit(0);
process.stdin.on("end", salir);
process.stdin.on("error", salir);
process.stdout.on("error", salir);
process.stdin.resume();

function quemar() {
  const fin = performance.now() + 20;
  while (performance.now() < fin) {
    // ocupa el núcleo; entre vueltas se mira si la entrada se cerró
  }
  setImmediate(quemar);
}

process.stdout.write("listo\n");
quemar();
