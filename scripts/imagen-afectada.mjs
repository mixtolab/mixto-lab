// ¿Este cambio puede afectar la imagen del modo servidor? Decide si corre su prueba de punta a
// punta (`deploy/server/image-connectors.test.mjs`), que tarda y pide Docker.
//
//   node scripts/imagen-afectada.mjs <base> <punta>
//
// Escribe una sola línea en la salida estándar: `si` o `no`. Lo que no sea exactamente `no` (una
// línea distinta, ninguna, un error del guion) se lee como `si`: ante la duda la prueba corre,
// nunca se salta. Los motivos van a la salida de errores. Quien lo llama (`.github/workflows/ci.yml`
// y el control local) hace:
//
//   [ "$(node scripts/imagen-afectada.mjs "$base" "$punta" 2>/dev/null)" = "no" ] || corre=1
//
// La lista vive solo aquí y va al revés. La imagen se arma con `COPY . .` y corre comandos
// que ninguna otra comprobación corre (`build:migrate`, `build:ops`, la salida `standalone`), así
// que cualquier archivo del repo puede romperla. Por eso la prueba corre salvo que TODO lo que
// cambió esté en la lista de lo que se sabe que no entra a lo que la imagen arma:
//   - documentos: `docs/` y cualquier `*.md`;
//   - pruebas y recorridos: `*.test.*`, `*.spec.*` y `apps/web/e2e/`;
//   - código de la app, `apps/web/src/` (otro cambio pide dejarlo fuera), salvo `apps/web/src/ops/`,
//     que `apps/web/build-ops.mjs` empaqueta en un solo archivo para la imagen;
//   - `.github/`, salvo `.github/workflows/ci.yml`, que define el trabajo de la imagen.
// `deploy/` nunca se exime, ni sus pruebas ni sus documentos: es la imagen y su prueba.
// Un archivo nuevo, de un tipo que no se previó, cae del lado de `si`: agregar a la lista de
// exentos es una decisión escrita aquí, con su prueba; no agregarlo solo cuesta una prueba de más.
// Sin ningún archivo cambiado también dice `si`: o no cambió nada (y la prueba sobra, pero no
// daña) o la base y la punta llegaron al revés o son el mismo commit, y desde aquí no se distingue.
import { execFileSync } from "node:child_process";
import { llamadoDirecto } from "../deploy/llamado-directo.mjs";

const PRUEBA = /\.(test|spec)\.[cm]?[jt]sx?$/;

/** Cada exento: por qué no afecta la imagen y cómo se reconoce el archivo. */
const EXENTOS = [
  { motivo: "documento", test: (f) => f.startsWith("docs/") || f.endsWith(".md") },
  { motivo: "prueba o recorrido", test: (f) => PRUEBA.test(f) || f.startsWith("apps/web/e2e/") },
  {
    motivo: "código de la app",
    test: (f) => f.startsWith("apps/web/src/") && !f.startsWith("apps/web/src/ops/"),
  },
  {
    motivo: "configuración de GitHub",
    test: (f) => f.startsWith(".github/") && f !== ".github/workflows/ci.yml",
  },
];

/** Decide por la lista de archivos cambiados: `{ afecta, motivos }`. */
export function decidir(archivos) {
  // Sin archivos no hay nada que eximir: no se puede decir "todo lo que cambió es exento".
  if (archivos.length === 0) {
    return {
      afecta: true,
      motivos: [
        "no hay ningún archivo cambiado entre la base y la punta (¿son el mismo commit, o van al revés?): se corre por si acaso",
      ],
    };
  }
  // `deploy/` nunca se exime: ahí viven el Dockerfile, el compose y la prueba de la imagen misma.
  const afectan = archivos.filter(
    (f) => f.startsWith("deploy/") || !EXENTOS.some((exento) => exento.test(f)),
  );
  if (afectan.length === 0) return { afecta: false, motivos: [] };
  const ejemplo = afectan.slice(0, 3).join(", ");
  return {
    afecta: true,
    motivos: [
      `cambia algo que puede entrar a la imagen: ${ejemplo}${afectan.length > 3 ? ", …" : ""}`,
    ],
  };
}

function archivosCambiados(base, punta, cwd) {
  const git = (rango) =>
    execFileSync("git", ["diff", "--name-only", "--no-renames", "-z", rango, "--"], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 256 * 1024 * 1024,
    })
      .split("\0")
      .filter((archivo) => archivo !== "");
  try {
    // Lo que cambió la rama desde que se separó de la base: lo que el PR trae.
    return git(`${base}...${punta}`);
  } catch {
    // Sin ancestro común a mano (una copia corta): se comparan las dos puntas, que da de más.
    return git(`${base}..${punta}`);
  }
}

/**
 * La decisión para dos commits. Nunca lanza: si no puede mirar (un commit que no encuentra, falta
 * un argumento, `git` falla), dice que sí. Devuelve `{ afecta, motivos }`.
 */
export function imagenAfectada(base, punta, cwd = process.cwd()) {
  if (!base || !punta) {
    return { afecta: true, motivos: ["faltan la base o la punta: se corre por si acaso"] };
  }
  // Un argumento que empieza con `-` lo leería git como una opción (`--output=…` escribe un archivo).
  if (base.startsWith("-") || punta.startsWith("-")) {
    return { afecta: true, motivos: ["la base o la punta no es un commit: se corre por si acaso"] };
  }
  try {
    return decidir(archivosCambiados(base, punta, cwd));
  } catch (error) {
    const detalle = error instanceof Error ? error.message.split("\n")[0] : String(error);
    return { afecta: true, motivos: [`no se pudo comparar ${base} con ${punta}: ${detalle}`] };
  }
}

if (llamadoDirecto(import.meta.url)) {
  const [base, punta] = process.argv.slice(2);
  const { afecta, motivos } = imagenAfectada(base, punta);
  for (const motivo of motivos) console.error(`imagen: ${motivo}`);
  if (!afecta) console.error("imagen: nada de lo que cambió afecta la imagen");
  console.log(afecta ? "si" : "no");
}
